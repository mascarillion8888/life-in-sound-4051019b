"""Standard-library tests for the persistent development-agent core."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime import (
    AcceptanceCriterion,
    AgentTask,
    DuplicateTaskError,
    InvalidTransitionError,
    LedgerCorruptionError,
    RunLedger,
    Supervisor,
    TaskPriority,
    TaskSource,
    TaskState,
)


def make_task(task_id: str = "task-1") -> AgentTask:
    return AgentTask(
        id=task_id,
        title="Implement bounded task state",
        source=TaskSource.USER,
        priority=TaskPriority.P1,
        baseline_branch="feature/test",
        baseline_sha="abc123",
        allowed_paths=("orchestra/agent_runtime",),
        excluded_paths=("src", "supabase/migrations"),
        acceptance=(AcceptanceCriterion("A1", "State is persisted", ("ledger event",)),),
    )


class AgentRuntimeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.ledger_path = Path(self.temp.name) / "runs.jsonl"
        self.ledger = RunLedger(self.ledger_path)
        self.supervisor = Supervisor(self.ledger)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_valid_transitions_and_evidence_gate(self) -> None:
        self.supervisor.create_task(make_task())
        self.supervisor.transition("task-1", TaskState.PREFLIGHT, reason="baseline verified")
        self.supervisor.transition("task-1", TaskState.PLANNING, reason="scope decomposed")
        self.supervisor.transition("task-1", TaskState.EXECUTING, reason="begin implementation")
        self.supervisor.transition("task-1", TaskState.REVIEWING, reason="implementation ready")
        self.supervisor.transition("task-1", TaskState.VERIFYING, reason="review passed")
        with self.assertRaises(InvalidTransitionError):
            self.supervisor.transition("task-1", TaskState.CHECKPOINTED, reason="no evidence")
        self.supervisor.transition(
            "task-1", TaskState.CHECKPOINTED, reason="tests passed", evidence=("test-run:42",)
        )
        self.supervisor.transition("task-1", TaskState.DONE, reason="verified", evidence=("ci:42",))
        self.assertEqual(self.supervisor.tasks["task-1"].state, TaskState.DONE)

    def test_forbidden_transition_does_not_append_event(self) -> None:
        self.supervisor.create_task(make_task())
        count_before = len(self.ledger.read_events())
        with self.assertRaises(InvalidTransitionError):
            self.supervisor.transition("task-1", TaskState.DONE, reason="skip gates", evidence=("fake",))
        self.assertEqual(len(self.ledger.read_events()), count_before)

    def test_duplicate_task_is_idempotent(self) -> None:
        first = self.supervisor.create_task(make_task())
        second = self.supervisor.create_task(make_task())
        self.assertEqual(first, second)
        self.assertEqual(len(self.ledger.read_events()), 1)

    def test_duplicate_task_with_different_content_is_rejected(self) -> None:
        self.supervisor.create_task(make_task())
        with self.assertRaises(DuplicateTaskError):
            changed = make_task().to_dict()
            changed["title"] = "different"
            self.supervisor.create_task(AgentTask.from_dict(changed))

    def test_recovery_restores_state_after_restart(self) -> None:
        self.supervisor.create_task(make_task())
        self.supervisor.transition("task-1", TaskState.PREFLIGHT, reason="preflight")
        self.supervisor.transition("task-1", TaskState.PLANNING, reason="plan")
        recovered = Supervisor.recover(RunLedger(self.ledger_path))
        self.assertEqual(recovered.tasks["task-1"].state, TaskState.PLANNING)
        self.assertEqual(recovered.tasks["task-1"].task.baseline_sha, "abc123")

    def test_recovery_skips_known_tool_role_and_repair_events(self) -> None:
        self.supervisor.create_task(make_task())
        self.supervisor.transition("task-1", TaskState.PREFLIGHT, reason="preflight")
        self.ledger.append("tool_started", "task-1", {"tool": "github"})
        self.ledger.append("role_finished", "task-1", {"role": "review", "status": "succeeded"})
        self.ledger.append(
            "repair_attempt",
            "task-1",
            {"fingerprint": "lint", "evidence_digest": "e1", "approach_id": "patch"},
        )
        recovered = Supervisor.recover(RunLedger(self.ledger_path))
        self.assertEqual(recovered.tasks["task-1"].state, TaskState.PREFLIGHT)

    def test_transition_recovery_detects_corrupt_source_state(self) -> None:
        self.supervisor.create_task(make_task())
        self.ledger.append(
            "task_transition",
            "task-1",
            {"from": "EXECUTING", "to": "REVIEWING", "reason": "bad", "evidence": []},
        )
        with self.assertRaises(LedgerCorruptionError):
            Supervisor.recover(RunLedger(self.ledger_path))

    def test_secret_redaction_in_nested_payload_and_inline_text(self) -> None:
        self.ledger.append(
            "tool_result",
            "task-1",
            {
                "api_key": "gsk_1234567890abcdefghijklmnop",
                "service_role_key": "legacy-service-role-secret-placeholder",
                "message": "request Authorization: Bearer abc.def.ghi failed",
                "nested": [{"access_token": "never-store-this"}],
            },
        )
        raw = self.ledger_path.read_text(encoding="utf-8")
        self.assertNotIn("gsk_1234567890", raw)
        self.assertNotIn("legacy-service-role-secret-placeholder", raw)
        self.assertNotIn("abc.def.ghi", raw)
        self.assertNotIn("never-store-this", raw)
        event = self.ledger.read_events()[0]
        self.assertEqual(event["payload"]["api_key"], "[REDACTED]")
        self.assertEqual(event["payload"]["service_role_key"], "[REDACTED]")

    def test_incomplete_final_record_is_truncated_on_recovery(self) -> None:
        self.supervisor.create_task(make_task())
        with self.ledger_path.open("ab") as stream:
            stream.write(b'{"event_id":"partial"')
        recovered = Supervisor.recover(RunLedger(self.ledger_path))
        self.assertIn("task-1", recovered.tasks)
        self.assertTrue(self.ledger_path.read_bytes().endswith(b"\n"))

    def test_complete_corrupt_record_fails_closed(self) -> None:
        self.supervisor.create_task(make_task())
        with self.ledger_path.open("ab") as stream:
            stream.write(b"not-json\n")
        with self.assertRaises(LedgerCorruptionError):
            self.ledger.read_events()

    def test_snapshot_is_atomic_round_trip_and_redacted(self) -> None:
        self.supervisor.create_task(make_task())
        self.ledger.write_snapshot({"tasks": {"task-1": "safe"}, "api_key": "gsk_1234567890abcdefghijklmnop"})
        snapshot = self.ledger.load_snapshot()
        self.assertIsNotNone(snapshot)
        self.assertIn("task-1", snapshot["tasks"])
        self.assertNotIn("gsk_1234567890", json.dumps(snapshot))
        self.assertEqual(snapshot["api_key"], "[REDACTED]")

    def test_blocked_task_can_resume_through_preflight(self) -> None:
        self.supervisor.create_task(make_task())
        self.supervisor.transition("task-1", TaskState.PREFLIGHT, reason="start")
        self.supervisor.transition("task-1", TaskState.BLOCKED, reason="credential unavailable")
        self.supervisor.transition("task-1", TaskState.PREFLIGHT, reason="credential configured")
        self.assertEqual(self.supervisor.tasks["task-1"].state, TaskState.PREFLIGHT)

    def test_duplicate_task_after_recovery_is_still_idempotent(self) -> None:
        self.supervisor.create_task(make_task())
        recovered = Supervisor.recover(RunLedger(self.ledger_path))
        recovered.create_task(make_task())
        self.assertEqual(len(self.ledger.read_events()), 1)

    def test_task_requires_acceptance_and_disjoint_paths(self) -> None:
        with self.assertRaises(ValueError):
            AgentTask(
                id="bad", title="bad", source=TaskSource.USER, priority=TaskPriority.P1,
                baseline_branch="main", baseline_sha="abc", allowed_paths=("src",),
                excluded_paths=("src",), acceptance=(AcceptanceCriterion("A", "criterion"),),
            )


if __name__ == "__main__":
    unittest.main()
