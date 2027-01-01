from __future__ import annotations
import tempfile
import unittest
from pathlib import Path
from orchestra.agent_runtime import AcceptanceCriterion, AgentTask, RunLedger, TaskPriority, TaskSource
from orchestra.agent_runtime.roles import CanonicalRole, RolePipeline, RoleResult, RoleStatus

class FakeRole:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, 0
    async def run(self, task, context):
        self.calls += 1
        if self.error:
            raise self.error
        return self.result

def make_task():
    return AgentTask(
        id="role-task", title="Run independent role pipeline", source=TaskSource.USER,
        priority=TaskPriority.P1, baseline_branch="feat/test", baseline_sha="abc123",
        allowed_paths=("orchestra/agent_runtime",), excluded_paths=("src",),
        acceptance=(AcceptanceCriterion("A1", "four distinct roles", ("role ledger",)),),
    )

class RolePipelineTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = RunLedger(Path(self.temp.name) / "runs.jsonl")
    def tearDown(self):
        self.temp.cleanup()
    def agents(self, review_status=RoleStatus.SUCCEEDED):
        results = {
            CanonicalRole.ARCHITECTURE: RoleResult(CanonicalRole.ARCHITECTURE, RoleStatus.SUCCEEDED, "scope fixed", ("baseline sha",)),
            CanonicalRole.CODING: RoleResult(CanonicalRole.CODING, RoleStatus.SUCCEEDED, "implementation ready", ("commit sha",)),
            CanonicalRole.REVIEW: RoleResult(
                CanonicalRole.REVIEW, review_status, "review completed",
                ("review report",) if review_status is RoleStatus.SUCCEEDED else (),
                blockers=("security finding",) if review_status is RoleStatus.BLOCKED else (),
                approved=review_status is RoleStatus.SUCCEEDED,
            ),
            CanonicalRole.TESTING: RoleResult(CanonicalRole.TESTING, RoleStatus.SUCCEEDED, "tests pass", ("CI run",), approved=True),
        }
        return {role: FakeRole(results[role]) for role in CanonicalRole}
    async def test_pipeline_runs_four_roles_in_order_and_records_evidence(self):
        agents = self.agents()
        result = await RolePipeline(agents, self.ledger).run(make_task())
        self.assertEqual(result.status, RoleStatus.SUCCEEDED)
        self.assertEqual([x.role for x in result.results], list(RolePipeline.ORDER))
        self.assertTrue(all(x.calls == 1 for x in agents.values()))
        self.assertEqual(sum(e["event_type"] == "role_finished" for e in self.ledger.read_events()), 4)
    async def test_blocked_review_stops_before_testing(self):
        agents = self.agents(RoleStatus.BLOCKED)
        result = await RolePipeline(agents, self.ledger).run(make_task())
        self.assertEqual(result.status, RoleStatus.BLOCKED)
        self.assertEqual(result.stopped_at, CanonicalRole.REVIEW)
        self.assertEqual(agents[CanonicalRole.TESTING].calls, 0)
    async def test_pipeline_requires_four_distinct_agents(self):
        agents = self.agents()
        agents[CanonicalRole.REVIEW] = agents[CanonicalRole.CODING]
        with self.assertRaises(ValueError):
            RolePipeline(agents, self.ledger)
    async def test_pipeline_rejects_missing_role(self):
        agents = self.agents()
        del agents[CanonicalRole.TESTING]
        with self.assertRaises(ValueError):
            RolePipeline(agents, self.ledger)
    async def test_pipeline_stops_and_redacts_role_exception(self):
        agents = self.agents()
        agents[CanonicalRole.CODING] = FakeRole(error=RuntimeError("sensitive detail"))
        result = await RolePipeline(agents, self.ledger).run(make_task())
        self.assertEqual(result.status, RoleStatus.FAILED)
        self.assertNotIn("sensitive detail", self.ledger.path.read_text(encoding="utf-8"))
        self.assertEqual(agents[CanonicalRole.REVIEW].calls, 0)
    async def test_pipeline_rejects_wrong_role_identity(self):
        agents = self.agents()
        agents[CanonicalRole.CODING] = FakeRole(RoleResult(CanonicalRole.REVIEW, RoleStatus.SUCCEEDED, "wrong role", ("evidence",), approved=True))
        result = await RolePipeline(agents, self.ledger).run(make_task())
        self.assertEqual(result.status, RoleStatus.FAILED)
        self.assertEqual(result.stopped_at, CanonicalRole.CODING)
    def test_review_and_testing_require_approval_and_evidence(self):
        with self.assertRaises(ValueError):
            RoleResult(CanonicalRole.REVIEW, RoleStatus.SUCCEEDED, "review", ("report",))
        with self.assertRaises(ValueError):
            RoleResult(CanonicalRole.CODING, RoleStatus.SUCCEEDED, "done")

if __name__ == "__main__":
    unittest.main()
