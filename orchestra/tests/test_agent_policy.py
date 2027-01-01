"""Default-deny policy and guarded tool registry tests."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime import AcceptanceCriterion, AgentTask, RunLedger, Supervisor, TaskPriority, TaskSource
from orchestra.agent_runtime.policy import (
    PolicyConfig,
    PolicyEngine,
    ToolCapability,
    ToolRegistry,
    ToolRequest,
    ToolSpec,
)


class FakeAdapter:
    def __init__(self, result="ok", error: Exception | None = None) -> None:
        self.calls: list[ToolRequest] = []
        self.result = result
        self.error = error

    async def execute(self, request: ToolRequest):
        self.calls.append(request)
        if self.error:
            raise self.error
        return self.result


class AgentPolicyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = RunLedger(Path(self.temp.name) / "runs.jsonl")
        self.supervisor = Supervisor(self.ledger)
        self.supervisor.create_task(AgentTask(
            id="task-1",
            title="Policy test task",
            source=TaskSource.USER,
            priority=TaskPriority.P1,
            baseline_branch="feature/policy-tests",
            baseline_sha="abc123",
            allowed_paths=("orchestra",),
            excluded_paths=("orchestra/private",),
            acceptance=(AcceptanceCriterion("A1", "Tool policy is enforced"),),
        ))

    def task_resolver(self, task_id: str):
        record = self.supervisor.tasks.get(task_id)
        return record.task if record else None

    def registry(self, policy: PolicyEngine | None = None) -> ToolRegistry:
        return ToolRegistry(policy or PolicyEngine(), self.ledger, task_resolver=self.task_resolver)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def request(self, **overrides) -> ToolRequest:
        values = {
            "tool": "github",
            "operation": "read_file",
            "target": "repo:life-in-sound",
            "capability": ToolCapability.READ,
        }
        values.update(overrides)
        return ToolRequest(**values)

    def test_default_policy_allows_allowlisted_read(self) -> None:
        decision = PolicyEngine().authorize(self.request())
        self.assertTrue(decision.allowed)

    def test_branch_write_only_allows_non_main_branch(self) -> None:
        policy = PolicyEngine()
        allowed = policy.authorize(
            self.request(operation="update_file", target="branch:feat/task", capability=ToolCapability.BRANCH_WRITE)
        )
        denied = policy.authorize(
            self.request(operation="update_file", target="branch:main", capability=ToolCapability.BRANCH_WRITE)
        )
        self.assertTrue(allowed.allowed)
        self.assertFalse(denied.allowed)

    def test_production_write_requires_exact_approval(self) -> None:
        config = PolicyConfig(
            allowed_capabilities=frozenset({ToolCapability.READ, ToolCapability.PRODUCTION_WRITE})
        )
        self.assertFalse(
            PolicyEngine(config).authorize(
                self.request(operation="deploy", target="production", capability=ToolCapability.PRODUCTION_WRITE)
            ).allowed
        )
        approved = PolicyConfig(
            allowed_capabilities=frozenset({ToolCapability.PRODUCTION_WRITE}),
            approved_operations=frozenset({("github", "deploy", "production")}),
        )
        self.assertTrue(
            PolicyEngine(approved).authorize(
                self.request(operation="deploy", target="production", capability=ToolCapability.PRODUCTION_WRITE)
            ).allowed
        )

    def test_secret_read_requires_exact_approval(self) -> None:
        request = self.request(operation="read_secret", target="vercel:production", capability=ToolCapability.SECRET_READ)
        denied = PolicyEngine(PolicyConfig(allowed_capabilities=frozenset({ToolCapability.SECRET_READ})))
        self.assertFalse(denied.authorize(request).allowed)
        approved = PolicyEngine(
            PolicyConfig(
                allowed_capabilities=frozenset({ToolCapability.SECRET_READ}),
                approved_operations=frozenset({("github", "read_secret", "vercel:production")}),
            )
        )
        self.assertTrue(approved.authorize(request).allowed)

    def test_network_host_must_be_allowlisted(self) -> None:
        policy = PolicyEngine(PolicyConfig(allowed_network_hosts=frozenset({"api.github.com"})))
        self.assertTrue(policy.authorize(self.request(network_host="api.github.com")).allowed)
        self.assertFalse(policy.authorize(self.request(network_host="example.com")).allowed)

    def test_spending_requires_persistent_budget_and_resumes_from_ledger(self) -> None:
        config = PolicyConfig(
            allowed_tools=frozenset({"model"}),
            allowed_capabilities=frozenset({ToolCapability.SPENDING}),
            spend_limit_usd=1.0,
        )
        with self.assertRaises(ValueError):
            PolicyEngine(config)
        policy = PolicyEngine(config, ledger=self.ledger, budget_scope="daily")
        request = self.request(
            tool="model", operation="generate", target="provider:groq",
            capability=ToolCapability.SPENDING, estimated_cost_usd=0.65,
        )
        self.assertTrue(policy.authorize(request, task_id="task-1").allowed)
        self.assertFalse(policy.authorize(request, task_id="task-2").allowed)
        recovered = PolicyEngine(config, ledger=RunLedger(self.ledger.path), budget_scope="daily")
        self.assertAlmostEqual(recovered.spent_usd, 0.65)
        self.assertFalse(recovered.authorize(request).allowed)

    async def test_denied_request_never_calls_adapter_and_is_audited(self) -> None:
        adapter = FakeAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"deploy": ToolCapability.PRODUCTION_WRITE}), adapter)
        result = await registry.invoke(
            "task-1",
            self.request(operation="deploy", target="production", capability=ToolCapability.PRODUCTION_WRITE),
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])
        self.assertEqual(self.ledger.read_events()[-1]["event_type"], "tool_denied")

    async def test_dry_run_does_not_invoke_adapter_or_charge_budget(self) -> None:
        config = PolicyConfig(
            allowed_tools=frozenset({"model"}),
            allowed_capabilities=frozenset({ToolCapability.SPENDING}),
            spend_limit_usd=1.0,
        )
        policy = PolicyEngine(config, ledger=self.ledger)
        adapter = FakeAdapter()
        registry = self.registry(policy)
        registry.register(ToolSpec("model", {"generate": ToolCapability.SPENDING}), adapter)
        request = self.request(
            tool="model", operation="generate", target="provider:test",
            capability=ToolCapability.SPENDING, estimated_cost_usd=0.5,
        )
        result = await registry.invoke("task-1", request, dry_run=True)
        self.assertEqual(result.status, "dry_run")
        self.assertEqual(adapter.calls, [])
        self.assertEqual(policy.spent_usd, 0.0)

    async def test_successful_tool_call_is_audited_and_returns_data(self) -> None:
        adapter = FakeAdapter(result={"status": "ok"})
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        result = await registry.invoke("task-1", self.request(arguments={"path": "orchestra/agent_runtime/policy.py"}))
        self.assertEqual(result.status, "success")
        self.assertEqual(result.data, {"status": "ok"})
        self.assertEqual([e["event_type"] for e in self.ledger.read_events()], ["task_created", "tool_started", "tool_succeeded"])

    async def test_secret_arguments_are_redacted_in_tool_audit(self) -> None:
        adapter = FakeAdapter(result="ok")
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        request = self.request(arguments={"path": "orchestra/agent_runtime/policy.py", "api_key": "gsk_1234567890abcdefghijklmnop"})
        await registry.invoke("task-1", request)
        raw = self.ledger.path.read_text(encoding="utf-8")
        self.assertNotIn("gsk_1234567890", raw)

    async def test_unknown_tool_is_denied(self) -> None:
        registry = self.registry()
        result = await registry.invoke("task-1", self.request(tool="unknown"))
        self.assertEqual(result.status, "denied")

    async def test_operation_must_match_registered_capability(self) -> None:
        adapter = FakeAdapter()
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        result = await registry.invoke(
            "task-1", self.request(operation="delete_repo", capability=ToolCapability.READ)
        )
        self.assertEqual(result.status, "denied")
        self.assertEqual(adapter.calls, [])

    async def test_adapter_failure_is_caught_and_logged_without_error_text(self) -> None:
        adapter = FakeAdapter(error=RuntimeError("secret-bearing failure text"))
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), adapter)
        result = await registry.invoke("task-1", self.request(arguments={"path": "orchestra/agent_runtime/policy.py"}))
        self.assertEqual(result.status, "error")
        self.assertEqual(result.reason, "RuntimeError")
        raw = self.ledger.path.read_text(encoding="utf-8")
        self.assertNotIn("secret-bearing failure text", raw)
        self.assertEqual(self.ledger.read_events()[-1]["event_type"], "tool_failed")

    async def test_duplicate_tool_registration_is_rejected(self) -> None:
        registry = self.registry()
        registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), FakeAdapter())
        with self.assertRaises(ValueError):
            registry.register(ToolSpec("github", {"read_file": ToolCapability.READ}), FakeAdapter())


if __name__ == "__main__":
    unittest.main()
