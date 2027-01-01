"""Focused security regression tests for the autonomous agent tool boundary."""

from __future__ import annotations

import subprocess
import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime import (
    AcceptanceCriterion, AgentTask, RunLedger, Supervisor,
    TaskPriority, TaskSource,
)
from orchestra.agent_runtime.models import TaskState
from orchestra.agent_runtime.workspace import WorkspaceAdapter
from orchestra.agent_runtime.policy import (
    PolicyConfig,
    PolicyEngine,
    ToolCapability,
    ToolRegistry,
    ToolRequest,
    ToolSpec,
)


class RecordingAdapter:
    def __init__(self) -> None:
        self.calls: list[ToolRequest] = []

    async def execute(self, request: ToolRequest) -> str:
        self.calls.append(request)
        return "executed"


class AgentSecurityRegressionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = RunLedger(Path(self.temp.name) / "security.jsonl")
        self.supervisor = Supervisor(self.ledger)
        self.supervisor.create_task(AgentTask(
            id="security-task",
            title="Security boundary test",
            source=TaskSource.USER,
            priority=TaskPriority.P1,
            baseline_branch="feature/security",
            baseline_sha="abc123",
            allowed_paths=("orchestra/agent_runtime",),
            excluded_paths=("orchestra/agent_runtime/private",),
            acceptance=(AcceptanceCriterion("A1", "Scoped paths are enforced"),),
        ))

    def task_resolver(self, task_id: str) -> AgentTask | None:
        record = self.supervisor.tasks.get(task_id)
        return record.task if record else None

    def task_state_resolver(self, task_id: str):
        record = self.supervisor.tasks.get(task_id)
        return record.state if record else None

    def registry(self, policy: PolicyEngine | None = None, *, branch: str | None = "feature/security") -> ToolRegistry:
        return ToolRegistry(
            policy or PolicyEngine(),
            self.ledger,
            task_resolver=self.task_resolver,
            task_state_resolver=self.task_state_resolver,
            checkout_branch_resolver=lambda: branch,
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def request(self, **overrides: object) -> ToolRequest:
        values: dict[str, object] = {
            "tool": "github",
            "operation": "read_file",
            "target": "repo:life-in-sound",
            "capability": ToolCapability.READ,
        }
        values.update(overrides)
        return ToolRequest(**values)  # type: ignore[arg-type]

    def test_privileged_capabilities_fail_closed_without_exact_grant(self) -> None:
        privileged = (
            (ToolCapability.PRODUCTION_WRITE, "deploy", "production"),
            (ToolCapability.SECRET_READ, "read_secret", "vercel:production"),
            (ToolCapability.SECRET_WRITE, "write_secret", "vercel:production"),
            (ToolCapability.DESTRUCTIVE, "delete", "repo:life-in-sound"),
        )
        for capability, operation, target in privileged:
            with self.subTest(capability=capability.value):
                config = PolicyConfig(
                    allowed_capabilities=frozenset({capability}),
                )
                decision = PolicyEngine(config).authorize(
                    self.request(
                        operation=operation,
                        target=target,
                        capability=capability,
                    )
                )
                self.assertFalse(decision.allowed)
                self.assertIn("exact operation approval", decision.reason)

    def test_exact_grant_does_not_authorize_a_different_target_or_operation(self) -> None:
        config = PolicyConfig(
            allowed_capabilities=frozenset({ToolCapability.PRODUCTION_WRITE}),
            approved_operations=frozenset({("github", "deploy", "preview:pr-42")}),
        )
        policy = PolicyEngine(config)
        self.assertTrue(
            policy.authorize(
                self.request(
                    operation="deploy",
                    target="preview:pr-42",
                    capability=ToolCapability.PRODUCTION_WRITE,
                )
            ).allowed
        )
        self.assertFalse(
            policy.authorize(
                self.request(
                    operation="deploy",
                    target="production",
                    capability=ToolCapability.PRODUCTION_WRITE,
                )
            ).allowed
        )
        self.assertFalse(
            policy.authorize(
                self.request(
                    operation="delete",
                    target="preview:pr-42",
                    capability=ToolCapability.PRODUCTION_WRITE,
                )
            ).allowed
        )

    def test_main_branch_write_is_denied(self) -> None:
        policy = PolicyEngine()
        decision = policy.authorize(
            self.request(
                operation="update_file",
                target="branch:main",
                capability=ToolCapability.BRANCH_WRITE,
            )
        )
        self.assertFalse(decision.allowed)

    def test_unapproved_network_host_is_denied(self) -> None:
        policy = PolicyEngine(
            PolicyConfig(allowed_network_hosts=frozenset({"api.github.com"}))
        )
        self.assertTrue(
            policy.authorize(self.request(network_host="API.GITHUB.COM")).allowed
        )
        self.assertFalse(
            policy.authorize(self.request(network_host="attacker.example")).allowed
        )

    async def test_denied_privileged_request_never_reaches_adapter(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(
            ToolSpec("github", {"deploy": ToolCapability.PRODUCTION_WRITE}),
            adapter,
        )
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="deploy",
                target="production",
                capability=ToolCapability.PRODUCTION_WRITE,
            ),
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])
        self.assertEqual(
            self.ledger.read_events()[-1]["event_type"],
            "tool_denied",
        )

    async def test_service_role_and_provider_tokens_never_enter_ledger(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(
            ToolSpec("github", {"read_file": ToolCapability.READ}),
            adapter,
        )
        await registry.invoke(
            "security-task",
            self.request(
                arguments={
                    "path": "orchestra/agent_runtime/ledger.py",
                    "service_role_key": "legacy-service-role-secret-placeholder",
                    "supabase_secret": "sb_secret_1234567890abcdefghijklmnop",
                    "authorization": "Bearer abc.def.ghi",
                },
            ),
        )
        raw = self.ledger.path.read_text(encoding="utf-8")
        self.assertNotIn("legacy-service-role-secret-placeholder", raw)
        self.assertNotIn("sb_secret_1234567890", raw)
        self.assertNotIn("abc.def.ghi", raw)

    async def test_in_scope_file_path_reaches_adapter(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(arguments={"path": "orchestra/agent_runtime/policy.py"}),
        )
        self.assertEqual(result.status, "success")
        self.assertEqual(len(adapter.calls), 1)

    async def test_out_of_scope_and_excluded_paths_are_denied_before_adapter(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        for path in ("src/app.ts", "orchestra/agent_runtime/private/secret.py"):
            with self.subTest(path=path):
                result = await registry.invoke(
                    "security-task", self.request(arguments={"path": path})
                )
                self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])

    async def test_path_traversal_absolute_and_windows_paths_are_denied(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        for path in (
            "orchestra/agent_runtime/../../src/secrets.env",
            "/etc/passwd",
            "C:/Windows/system.ini",
            "orchestra\\\\agent_runtime\\\\policy.py",
        ):
            with self.subTest(path=path):
                result = await registry.invoke(
                    "security-task", self.request(arguments={"path": path})
                )
                self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])

    async def test_mutation_is_denied_before_execution_when_task_is_not_executing(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"update_file": ToolCapability.BRANCH_WRITE}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="update_file",
                target="branch:feature/security",
                capability=ToolCapability.BRANCH_WRITE,
                arguments={"path": "orchestra/agent_runtime/policy.py"},
            ),
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])
        self.assertEqual(self.ledger.read_events()[-1]["event_type"], "tool_denied")

    async def test_mutation_fails_closed_when_trusted_resolvers_are_missing(self) -> None:
        adapter = RecordingAdapter()
        registry = ToolRegistry(
            PolicyEngine(), self.ledger, task_resolver=self.task_resolver,
        )
        registry.register(ToolSpec("github", {"update_file": ToolCapability.BRANCH_WRITE}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="update_file",
                target="branch:feature/security",
                capability=ToolCapability.BRANCH_WRITE,
                arguments={"path": "orchestra/agent_runtime/policy.py"},
            ),
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])
        self.assertEqual(self.ledger.read_events()[-1]["event_type"], "tool_denied")

    async def test_resolver_exceptions_fail_closed_before_adapter(self) -> None:
        self.supervisor.transition("security-task", TaskState.PREFLIGHT, reason="test")
        self.supervisor.transition("security-task", TaskState.PLANNING, reason="test")
        self.supervisor.transition("security-task", TaskState.EXECUTING, reason="test")
        adapter = RecordingAdapter()
        cases = (
            ToolRegistry(
                PolicyEngine(), self.ledger,
                task_resolver=lambda _task_id: (_ for _ in ()).throw(RuntimeError("task source offline")),
            ),
            ToolRegistry(
                PolicyEngine(), self.ledger,
                task_resolver=self.task_resolver,
                task_state_resolver=lambda _task_id: (_ for _ in ()).throw(RuntimeError("state source offline")),
                checkout_branch_resolver=lambda: "feature/security",
            ),
            ToolRegistry(
                PolicyEngine(), self.ledger,
                task_resolver=self.task_resolver,
                task_state_resolver=self.task_state_resolver,
                checkout_branch_resolver=lambda: (_ for _ in ()).throw(RuntimeError("git unavailable")),
            ),
            ToolRegistry(
                PolicyEngine(), self.ledger,
                task_resolver=self.task_resolver,
                task_state_resolver=lambda _task_id: "EXECUTING",
                checkout_branch_resolver=lambda: "feature/security",
            ),
        )
        for registry in cases:
            registry.register(
                ToolSpec("github", {"update_file": ToolCapability.BRANCH_WRITE}), adapter,
            )
            result = await registry.invoke(
                "security-task",
                self.request(
                    operation="update_file",
                    target="branch:feature/security",
                    capability=ToolCapability.BRANCH_WRITE,
                    arguments={"path": "orchestra/agent_runtime/policy.py"},
                ),
            )
            self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])

    async def test_repository_file_mutation_cannot_use_preview_write_capability(self) -> None:
        policy = PolicyEngine(PolicyConfig(
            allowed_capabilities=frozenset({
                ToolCapability.READ, ToolCapability.BRANCH_WRITE, ToolCapability.PREVIEW_WRITE,
            }),
        ))
        adapter = RecordingAdapter()
        registry = self.registry(policy)
        registry.register(ToolSpec("github", {"update_file": ToolCapability.PREVIEW_WRITE}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="update_file",
                target="preview:pr-42",
                capability=ToolCapability.PREVIEW_WRITE,
                arguments={"path": "orchestra/agent_runtime/policy.py"},
            ),
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])

    async def test_workspace_factory_binds_supervisor_and_real_checkout(self) -> None:
        self.supervisor.transition("security-task", TaskState.PREFLIGHT, reason="test")
        self.supervisor.transition("security-task", TaskState.PLANNING, reason="test")
        self.supervisor.transition("security-task", TaskState.EXECUTING, reason="test")
        checkout = Path(self.temp.name) / "feature-checkout"
        checkout.mkdir()
        subprocess.run(
            ["git", "init", "--quiet", "--initial-branch=feature/security", str(checkout)],
            check=True,
            capture_output=True,
            text=True,
        )
        with WorkspaceAdapter(checkout) as workspace:
            registry = ToolRegistry.for_workspace(
                PolicyEngine(), self.ledger,
                supervisor=self.supervisor, workspace=workspace,
            )
            adapter = RecordingAdapter()
            registry.register(
                ToolSpec("github", {"update_file": ToolCapability.BRANCH_WRITE}),
                adapter,
            )
            result = await registry.invoke(
                "security-task",
                self.request(
                    operation="update_file",
                    target="branch:feature/security",
                    capability=ToolCapability.BRANCH_WRITE,
                    arguments={"path": "orchestra/agent_runtime/policy.py"},
                ),
            )
            self.assertEqual(result.status, "success")
            self.assertEqual(len(adapter.calls), 1)

    async def test_non_branch_write_capabilities_also_require_executing_task(self) -> None:
        self.supervisor.transition("security-task", TaskState.PREFLIGHT, reason="test")
        self.supervisor.transition("security-task", TaskState.PLANNING, reason="test")
        self.supervisor.transition("security-task", TaskState.EXECUTING, reason="test")
        adapter = RecordingAdapter()
        registry = self.registry(PolicyEngine(PolicyConfig(
            allowed_capabilities=frozenset({
                ToolCapability.READ, ToolCapability.BRANCH_WRITE, ToolCapability.PREVIEW_WRITE,
            }),
        )))
        registry.register(ToolSpec("github", {"deploy": ToolCapability.PREVIEW_WRITE}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="deploy",
                target="preview:pr-42",
                capability=ToolCapability.PREVIEW_WRITE,
            ),
        )
        self.assertEqual(result.status, "success")
        self.assertEqual(len(adapter.calls), 1)

    async def test_every_branch_write_capability_is_gated_even_for_unlisted_operation(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"custom_mutation": ToolCapability.BRANCH_WRITE}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="custom_mutation",
                target="branch:feature/security",
                capability=ToolCapability.BRANCH_WRITE,
            ),
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])

    async def test_mutation_requires_verified_matching_feature_branch(self) -> None:
        self.supervisor.transition("security-task", TaskState.PREFLIGHT, reason="test")
        self.supervisor.transition("security-task", __import__("orchestra.agent_runtime.models", fromlist=["TaskState"]).TaskState.PLANNING, reason="test")
        self.supervisor.transition("security-task", __import__("orchestra.agent_runtime.models", fromlist=["TaskState"]).TaskState.EXECUTING, reason="test")
        for branch in (None, "main", "feature/other"):
            adapter = RecordingAdapter()
            registry = self.registry(branch=branch)
            registry.register(ToolSpec("github", {"update_file": ToolCapability.BRANCH_WRITE}), adapter)
            result = await registry.invoke(
                "security-task",
                self.request(
                    operation="update_file",
                    target="branch:feature/security",
                    capability=ToolCapability.BRANCH_WRITE,
                    arguments={"path": "orchestra/agent_runtime/policy.py"},
                ),
            )
            self.assertEqual(result.status, "denied")
            self.assertEqual(adapter.calls, [])
        adapter = RecordingAdapter()
        registry = self.registry(branch="feature/security")
        registry.register(ToolSpec("github", {"update_file": ToolCapability.BRANCH_WRITE}), adapter)
        result = await registry.invoke(
            "security-task",
            self.request(
                operation="update_file",
                target="branch:feature/security",
                capability=ToolCapability.BRANCH_WRITE,
                arguments={"path": "orchestra/agent_runtime/policy.py"},
            ),
        )
        self.assertEqual(result.status, "success")
        self.assertEqual(len(adapter.calls), 1)

    async def test_file_operation_without_path_or_trusted_task_is_denied(self) -> None:
        adapter = RecordingAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        missing_path = await registry.invoke("security-task", self.request())
        unknown_task = await registry.invoke(
            "untrusted-task", self.request(arguments={"path": "orchestra/agent_runtime/policy.py"})
        )
        self.assertEqual(missing_path.status, "denied")
        self.assertEqual(unknown_task.status, "denied")
        self.assertEqual(adapter.calls, [])


if __name__ == "__main__":
    unittest.main()
