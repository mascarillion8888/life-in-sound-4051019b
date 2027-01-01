"""Default-deny tool policy and guarded adapter registry (A2)."""

from __future__ import annotations

import math
import re
import threading
from pathlib import PurePosixPath
from collections.abc import Callable
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Protocol

from .ledger import RunLedger
from .models import AgentTask, TaskState


class ToolCapability(str, Enum):
    READ = "read"
    BRANCH_WRITE = "branch_write"
    PREVIEW_WRITE = "preview_write"
    PRODUCTION_WRITE = "production_write"
    SECRET_READ = "secret_read"
    SECRET_WRITE = "secret_write"
    SPENDING = "spending"
    DESTRUCTIVE = "destructive"


@dataclass(frozen=True)
class ToolRequest:
    tool: str
    operation: str
    target: str
    capability: ToolCapability
    arguments: dict[str, Any] = field(default_factory=dict)
    network_host: str | None = None
    estimated_cost_usd: float = 0.0

    def __post_init__(self) -> None:
        if not self.tool.strip() or not self.operation.strip() or not self.target.strip():
            raise ValueError("tool, operation and target must be non-empty")
        if not math.isfinite(self.estimated_cost_usd) or self.estimated_cost_usd < 0:
            raise ValueError("estimated cost must be finite and non-negative")


@dataclass(frozen=True)
class PolicyConfig:
    allowed_tools: frozenset[str] = frozenset({"github", "workspace"})
    allowed_capabilities: frozenset[ToolCapability] = frozenset(
        {ToolCapability.READ, ToolCapability.BRANCH_WRITE}
    )
    allowed_network_hosts: frozenset[str] = frozenset()
    approved_operations: frozenset[tuple[str, str, str]] = frozenset()
    spend_limit_usd: float = 0.0

    def __post_init__(self) -> None:
        if not math.isfinite(self.spend_limit_usd) or self.spend_limit_usd < 0:
            raise ValueError("spend limit must be finite and non-negative")


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    reason: str
    budget_charged_usd: float = 0.0


class PolicyEngine:
    """Deterministic policy gate. Model output can never expand this config."""

    _EXACT_APPROVAL_CAPABILITIES = frozenset(
        {
            ToolCapability.PRODUCTION_WRITE,
            ToolCapability.SECRET_READ,
            ToolCapability.SECRET_WRITE,
            ToolCapability.DESTRUCTIVE,
        }
    )

    def __init__(
        self,
        config: PolicyConfig | None = None,
        *,
        ledger: RunLedger | None = None,
        budget_scope: str = "agent",
    ) -> None:
        self.config = config or PolicyConfig()
        self.ledger = ledger
        self.budget_scope = budget_scope
        self._lock = threading.Lock()
        if self.config.spend_limit_usd > 0 and ledger is None:
            raise ValueError("a persistent ledger is required when spending is enabled")
        self._spent_usd = self._recover_spend()

    def _recover_spend(self) -> float:
        if self.ledger is None:
            return 0.0
        total = 0.0
        for event in self.ledger.read_events():
            if event["event_type"] != "tool_budget_reserved":
                continue
            payload = event["payload"]
            if payload.get("scope") == self.budget_scope:
                total += float(payload.get("cost_usd", 0.0))
        return total

    @property
    def spent_usd(self) -> float:
        return self._spent_usd

    def authorize(
        self,
        request: ToolRequest,
        *,
        task_id: str = "policy",
        reserve_budget: bool = True,
    ) -> PolicyDecision:
        if request.tool not in self.config.allowed_tools:
            return PolicyDecision(False, "tool is not allowlisted")
        if request.network_host:
            host = request.network_host.lower().rstrip(".")
            allowed_hosts = {item.lower().rstrip(".") for item in self.config.allowed_network_hosts}
            if host not in allowed_hosts:
                return PolicyDecision(False, "network host is not allowlisted")
        if request.capability not in self.config.allowed_capabilities:
            return PolicyDecision(False, f"capability {request.capability.value} is not enabled")
        if request.capability is ToolCapability.BRANCH_WRITE and not dry_run:
            if not request.target.startswith("branch:") or request.target.lower() == "branch:main":
                return PolicyDecision(False, "branch writes are restricted to non-main branches")
        if request.capability is ToolCapability.PREVIEW_WRITE and not request.target.startswith("preview:"):
            return PolicyDecision(False, "preview writes require a preview target")
        if request.capability in self._EXACT_APPROVAL_CAPABILITIES:
            grant = (request.tool, request.operation, request.target)
            if grant not in self.config.approved_operations:
                return PolicyDecision(False, "exact operation approval is missing")
        cost = request.estimated_cost_usd
        if request.capability is ToolCapability.SPENDING and cost <= 0:
            return PolicyDecision(False, "spending action requires a positive cost estimate")
        if cost > 0:
            with self._lock:
                if self._spent_usd + cost > self.config.spend_limit_usd:
                    return PolicyDecision(False, "spending budget would be exceeded")
                if reserve_budget:
                    if self.ledger is None:
                        return PolicyDecision(False, "persistent spending ledger is unavailable")
                    self.ledger.append(
                        "tool_budget_reserved",
                        task_id,
                        {
                            "scope": self.budget_scope,
                            "cost_usd": cost,
                            "tool": request.tool,
                            "operation": request.operation,
                        },
                    )
                    self._spent_usd += cost
                return PolicyDecision(
                    True,
                    "allowed by policy",
                    budget_charged_usd=cost if reserve_budget else 0.0,
                )
        return PolicyDecision(True, "allowed by policy")


@dataclass(frozen=True)
class ToolSpec:
    name: str
    operations: dict[str, ToolCapability]

    def __post_init__(self) -> None:
        if not self.name.strip() or not self.operations:
            raise ValueError("tool spec requires a name and at least one operation")


class ToolAdapter(Protocol):
    async def execute(self, request: ToolRequest) -> Any: ...


@dataclass(frozen=True)
class ToolResult:
    status: str
    data: Any = None
    reason: str | None = None


class ToolRegistry:
    """Registry that checks tool schema and policy before any adapter call."""

    def __init__(
        self,
        policy: PolicyEngine,
        ledger: RunLedger,
        *,
        task_resolver: Callable[[str], AgentTask | None] | None = None,
        task_state_resolver: Callable[[str], Any | None] | None = None,
        checkout_branch_resolver: Callable[[], str | None] | None = None,
    ) -> None:
        self.policy = policy
        self.ledger = ledger
        # Resolvers must read trusted runtime state, never model output.
        self.task_resolver = task_resolver
        self.task_state_resolver = task_state_resolver
        self.checkout_branch_resolver = checkout_branch_resolver
        self._adapters: dict[str, tuple[ToolSpec, ToolAdapter]] = {}

    @classmethod
    def for_workspace(
        cls,
        policy: PolicyEngine,
        ledger: RunLedger,
        *,
        supervisor: Any,
        workspace: Any,
    ) -> "ToolRegistry":
        """Bind authorization to trusted Supervisor state and one pinned workspace.

        The supplied objects are runtime-owned dependencies, never model input.
        This factory avoids accidentally wiring caller-provided task state or a
        branch string into mutation authorization.
        """
        def task_record(task_id: str) -> Any:
            return supervisor.tasks.get(task_id)

        return cls(
            policy,
            ledger,
            task_resolver=lambda task_id: (
                record.task if (record := task_record(task_id)) is not None else None
            ),
            task_state_resolver=lambda task_id: (
                record.state if (record := task_record(task_id)) is not None else None
            ),
            checkout_branch_resolver=workspace.current_branch,
        )

    def register(self, spec: ToolSpec, adapter: ToolAdapter) -> None:
        if spec.name in self._adapters:
            raise ValueError(f"tool already registered: {spec.name}")
        self._adapters[spec.name] = (spec, adapter)

    @staticmethod
    def _normalize_scoped_path(value: str) -> str | None:
        if not value or chr(0) in value or chr(92) in value or value.startswith("/"):
            return None
        if re.match(r"^[A-Za-z]:", value):
            return None
        parts = value.split("/")
        if any(part in {"", ".", ".."} for part in parts):
            return None
        normalized = PurePosixPath(value).as_posix()
        return normalized if normalized == value else None

    @classmethod
    def _path_in_scope(cls, value: str, task: AgentTask) -> tuple[bool, str]:
        normalized = cls._normalize_scoped_path(value)
        if normalized is None:
            return False, "path is absolute, non-canonical, or contains traversal"
        allowed = [cls._normalize_scoped_path(item) for item in task.allowed_paths]
        excluded = [cls._normalize_scoped_path(item) for item in task.excluded_paths]
        if any(item is None for item in (*allowed, *excluded)):
            return False, "task contains an invalid path boundary"
        if any(normalized == item or normalized.startswith(item + "/") for item in excluded if item):
            return False, "path is explicitly excluded by task scope"
        if not any(normalized == item or normalized.startswith(item + "/") for item in allowed if item):
            return False, "path is outside task allowed_paths"
        return True, "path is within task scope"

    @classmethod
    def _request_paths(cls, request: ToolRequest) -> tuple[list[str], str | None]:
        path_keys = {"path", "paths", "file_path", "file_paths", "source_path", "destination_path"}
        paths: list[str] = []
        for key in path_keys:
            if key not in request.arguments:
                continue
            value = request.arguments[key]
            if isinstance(value, str):
                paths.append(value)
            elif isinstance(value, (list, tuple)) and all(isinstance(item, str) for item in value):
                paths.extend(value)
            else:
                return [], f"{key} must be a path string or list of strings"
        file_operations = {"read_file", "write_file", "update_file", "delete_file", "list_directory", "create_file"}
        if request.operation in file_operations and not paths:
            return [], "file operation requires an explicit scoped path"
        return paths, None

    async def invoke(self, task_id: str, request: ToolRequest, *, dry_run: bool = False) -> ToolResult:
        registered = self._adapters.get(request.tool)
        if registered is None:
            self.ledger.append(
                "tool_denied",
                task_id,
                {"tool": request.tool, "operation": request.operation, "reason": "tool is not registered"},
            )
            return ToolResult("denied", reason="tool is not registered")

        spec, adapter = registered
        declared_capability = spec.operations.get(request.operation)
        if declared_capability is None or declared_capability is not request.capability:
            reason = "operation is not declared by the tool spec"
            self.ledger.append(
                "tool_denied",
                task_id,
                {"tool": request.tool, "operation": request.operation, "reason": reason},
            )
            return ToolResult("denied", reason=reason)

        try:
            task = self.task_resolver(task_id) if self.task_resolver is not None else None
        except Exception:
            task = None
        if not isinstance(task, AgentTask) or task.id != task_id:
            reason = "trusted task scope is unavailable"
            self.ledger.append("tool_denied", task_id, {
                "tool": request.tool, "operation": request.operation, "reason": reason,
            })
            return ToolResult("denied", reason=reason)
        mutating_operations = {
            "write_file", "update_file", "create_file", "delete_file",
            "commit", "push", "create_branch", "update_branch",
        }
        is_mutation = (
            request.operation in mutating_operations
            or request.capability in {
                ToolCapability.BRANCH_WRITE,
                ToolCapability.PREVIEW_WRITE,
                ToolCapability.PRODUCTION_WRITE,
                ToolCapability.SECRET_WRITE,
                ToolCapability.DESTRUCTIVE,
                ToolCapability.SPENDING,
            }
        )
        if is_mutation and request.capability not in {
            ToolCapability.BRANCH_WRITE,
            ToolCapability.PREVIEW_WRITE,
            ToolCapability.PRODUCTION_WRITE,
            ToolCapability.SECRET_WRITE,
            ToolCapability.DESTRUCTIVE,
            ToolCapability.SPENDING,
        }:
            reason = "mutating operation requires a write capability"
            self.ledger.append("tool_denied", task_id, {
                "tool": request.tool, "operation": request.operation, "reason": reason,
            })
            return ToolResult("denied", reason=reason)
        if is_mutation and not dry_run:
            try:
                state = self.task_state_resolver(task_id) if self.task_state_resolver else None
            except Exception:
                state = None
            if state is not TaskState.EXECUTING:
                reason = "task must be EXECUTING before mutation"
                self.ledger.append("tool_denied", task_id, {
                    "tool": request.tool, "operation": request.operation, "reason": reason,
                })
                return ToolResult("denied", reason=reason)
        if request.capability is ToolCapability.BRANCH_WRITE:
            try:
                actual_branch = self.checkout_branch_resolver() if self.checkout_branch_resolver else None
            except Exception:
                actual_branch = None
            expected_branch = task.baseline_branch
            if (
                not actual_branch
                or actual_branch == "main"
                or actual_branch != expected_branch
                or request.target != f"branch:{expected_branch}"
            ):
                reason = "trusted checkout branch does not match the task feature branch"
                self.ledger.append("tool_denied", task_id, {
                    "tool": request.tool, "operation": request.operation, "reason": reason,
                })
                return ToolResult("denied", reason=reason)

        paths, path_error = self._request_paths(request)
        if path_error:
            self.ledger.append("tool_denied", task_id, {
                "tool": request.tool, "operation": request.operation, "reason": path_error,
            })
            return ToolResult("denied", reason=path_error)
        for path in paths:
            allowed, reason = self._path_in_scope(path, task)
            if not allowed:
                self.ledger.append("tool_denied", task_id, {
                    "tool": request.tool, "operation": request.operation,
                    "path": path, "reason": reason,
                })
                return ToolResult("denied", reason=reason)

        decision = self.policy.authorize(request, task_id=task_id, reserve_budget=not dry_run)
        if not decision.allowed:
            self.ledger.append(
                "tool_denied",
                task_id,
                {
                    "tool": request.tool,
                    "operation": request.operation,
                    "target": request.target,
                    "reason": decision.reason,
                },
            )
            return ToolResult("denied", reason=decision.reason)

        if dry_run:
            self.ledger.append(
                "tool_dry_run",
                task_id,
                {"tool": request.tool, "operation": request.operation, "target": request.target},
            )
            return ToolResult("dry_run", reason="policy allowed; adapter not invoked")

        self.ledger.append(
            "tool_started",
            task_id,
            {
                "tool": request.tool,
                "operation": request.operation,
                "target": request.target,
                "arguments": request.arguments,
            },
        )
        try:
            data = await adapter.execute(request)
        except Exception as exc:
            error_type = type(exc).__name__
            self.ledger.append(
                "tool_failed",
                task_id,
                {
                    "tool": request.tool,
                    "operation": request.operation,
                    "target": request.target,
                    "error_type": error_type,
                },
            )
            return ToolResult("error", reason=error_type)

        self.ledger.append(
            "tool_succeeded",
            task_id,
            {"tool": request.tool, "operation": request.operation, "target": request.target},
        )
        return ToolResult("success", data=data)
