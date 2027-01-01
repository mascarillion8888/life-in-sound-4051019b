"""Focused security regression tests for the autonomous agent tool boundary."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime import RunLedger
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
        registry = ToolRegistry(PolicyEngine(), self.ledger)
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
        registry = ToolRegistry(PolicyEngine(), self.ledger)
        registry.register(
            ToolSpec("github", {"read_file": ToolCapability.READ}),
            adapter,
        )
        await registry.invoke(
            "security-task",
            self.request(
                arguments={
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


if __name__ == "__main__":
    unittest.main()
