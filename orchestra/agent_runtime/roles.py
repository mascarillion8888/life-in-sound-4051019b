"""Four-role execution pipeline with independent review and test gates (A3)."""
from __future__ import annotations
from dataclasses import dataclass
from enum import Enum
from types import MappingProxyType
from typing import Mapping, Protocol
from .ledger import RunLedger
from .models import AgentTask

class CanonicalRole(str, Enum):
    ARCHITECTURE = "architecture"
    CODING = "coding"
    REVIEW = "review"
    TESTING = "testing"

class RoleStatus(str, Enum):
    SUCCEEDED = "succeeded"
    BLOCKED = "blocked"
    FAILED = "failed"

@dataclass(frozen=True)
class RoleResult:
    role: CanonicalRole
    status: RoleStatus
    summary: str
    evidence: tuple[str, ...] = ()
    artifact_paths: tuple[str, ...] = ()
    blockers: tuple[str, ...] = ()
    approved: bool = False

    def __post_init__(self) -> None:
        if not self.summary.strip():
            raise ValueError("role result summary must be non-empty")
        if self.status is RoleStatus.SUCCEEDED and not any(x.strip() for x in self.evidence):
            raise ValueError("successful role result requires evidence")
        if self.status is RoleStatus.BLOCKED and not self.blockers:
            raise ValueError("blocked role result requires a blocker")
        if self.role in {CanonicalRole.REVIEW, CanonicalRole.TESTING} and self.status is RoleStatus.SUCCEEDED:
            if not self.approved:
                raise ValueError("review and testing roles must explicitly approve success")

class RoleAgent(Protocol):
    async def run(self, task: AgentTask, context: Mapping[CanonicalRole, RoleResult]) -> RoleResult: ...

@dataclass(frozen=True)
class PipelineResult:
    status: RoleStatus
    results: tuple[RoleResult, ...]
    stopped_at: CanonicalRole | None = None
    reason: str | None = None

class RolePipeline:
    ORDER = (CanonicalRole.ARCHITECTURE, CanonicalRole.CODING, CanonicalRole.REVIEW, CanonicalRole.TESTING)

    def __init__(self, agents: Mapping[CanonicalRole, RoleAgent], ledger: RunLedger) -> None:
        missing = set(self.ORDER) - set(agents)
        if missing:
            raise ValueError(f"missing canonical roles: {sorted(x.value for x in missing)}")
        identities = [id(agents[role]) for role in self.ORDER]
        if len(set(identities)) != len(identities):
            raise ValueError("architecture, coding, review and testing require separate role agents")
        self.agents = dict(agents)
        self.ledger = ledger

    async def run(self, task: AgentTask) -> PipelineResult:
        results: dict[CanonicalRole, RoleResult] = {}
        for role in self.ORDER:
            self.ledger.append("role_started", task.id, {"role": role.value})
            try:
                result = await self.agents[role].run(task, MappingProxyType(dict(results)))
            except Exception as exc:
                error_type = type(exc).__name__
                self.ledger.append("role_failed", task.id, {"role": role.value, "error_type": error_type})
                return PipelineResult(RoleStatus.FAILED, tuple(results.values()), role, error_type)
            if not isinstance(result, RoleResult):
                reason = "role output did not match the RoleResult contract"
                self.ledger.append("role_failed", task.id, {"role": role.value, "reason": reason})
                return PipelineResult(RoleStatus.FAILED, tuple(results.values()), role, reason)
            if result.role is not role:
                reason = "role output identity mismatch"
                self.ledger.append("role_failed", task.id, {"role": role.value, "reason": reason})
                return PipelineResult(RoleStatus.FAILED, tuple(results.values()), role, reason)
            self.ledger.append("role_finished", task.id, {
                "role": role.value, "status": result.status.value, "summary": result.summary,
                "evidence": list(result.evidence), "artifact_paths": list(result.artifact_paths),
                "blockers": list(result.blockers), "approved": result.approved,
            })
            results[role] = result
            if result.status is not RoleStatus.SUCCEEDED:
                return PipelineResult(result.status, tuple(results.values()), role, result.summary)
        return PipelineResult(RoleStatus.SUCCEEDED, tuple(results.values()))
