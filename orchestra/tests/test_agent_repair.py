from __future__ import annotations
import tempfile
import unittest
from pathlib import Path
from orchestra.agent_runtime import RunLedger
from orchestra.agent_runtime.repair import FailureKind, RepairAction, RepairController, RepairFailure

class RepairControllerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "runs.jsonl"
        self.ledger = RunLedger(self.path)
        self.controller = RepairController(self.ledger, max_attempts=3)
    def tearDown(self):
        self.temp.cleanup()
    def failure(self, evidence="e1", approach="patch-a", kind=FailureKind.VALIDATION):
        return RepairFailure("lint:src/file.ts", evidence, approach, kind)
    def test_transient_failure_allows_only_bounded_retries(self):
        for attempt in range(1, 4):
            decision = self.controller.decide("task-1", self.failure(f"e{attempt}", f"approach-{attempt}", FailureKind.TRANSIENT))
            self.assertEqual(decision.action, RepairAction.RETRY)
            self.assertEqual(decision.attempt, attempt)
        blocked = self.controller.decide("task-1", self.failure("e4", "approach-4", FailureKind.TRANSIENT))
        self.assertEqual(blocked.action, RepairAction.BLOCK)
        self.assertEqual(self.controller.attempts_for("task-1", "lint:src/file.ts"), 3)
    def test_same_failed_evidence_and_approach_cannot_repeat(self):
        self.assertEqual(self.controller.decide("task-1", self.failure()).action, RepairAction.REPLAN)
        self.assertEqual(self.controller.decide("task-1", self.failure()).action, RepairAction.BLOCK)
    def test_permission_credential_and_quota_failures_block(self):
        for kind in (FailureKind.PERMISSION, FailureKind.CREDENTIAL, FailureKind.QUOTA):
            self.assertEqual(self.controller.decide("task-1", self.failure(kind=kind)).action, RepairAction.BLOCK)
        self.assertEqual(self.controller.attempts_for("task-1", "lint:src/file.ts"), 0)
    def test_restart_recovers_attempt_history(self):
        self.controller.decide("task-1", self.failure())
        recovered = RepairController(RunLedger(self.path), max_attempts=3)
        self.assertEqual(recovered.attempts_for("task-1", "lint:src/file.ts"), 1)
        self.assertEqual(recovered.decide("task-1", self.failure()).action, RepairAction.BLOCK)
        self.assertEqual(recovered.decide("task-1", self.failure("e2", "patch-b")).action, RepairAction.REPLAN)
    def test_resolved_failure_clears_active_attempt_state(self):
        self.controller.decide("task-1", self.failure())
        self.controller.resolve("task-1", "lint:src/file.ts", evidence="CI run 123 passed")
        self.assertEqual(self.controller.attempts_for("task-1", "lint:src/file.ts"), 0)
        self.assertEqual(self.controller.decide("task-1", self.failure()).attempt, 1)
    def test_resolution_requires_evidence(self):
        with self.assertRaises(ValueError):
            self.controller.resolve("task-1", "lint:src/file.ts", evidence=" ")
    def test_attempt_limit_must_be_positive(self):
        with self.assertRaises(ValueError):
            RepairController(self.ledger, max_attempts=0)

if __name__ == "__main__":
    unittest.main()
