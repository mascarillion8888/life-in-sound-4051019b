from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime import (
    AcceptanceCriterion, AgentExecutor, AgentTask, CanonicalRole, RunLedger,
    RolePipeline, RoleResult, RoleStatus, Supervisor, TaskPriority, TaskQueue,
    TaskSource, TaskState,
)


def make_task(task_id: str = "exec-task", priority: TaskPriority = TaskPriority.P1, required_evidence: tuple[str, ...] = ("architecture evidence",)) -> AgentTask:
    return AgentTask(
        id=task_id, title="Execute queued task", source=TaskSource.USER, priority=priority,
        baseline_branch="feat/executor", baseline_sha="abc123",
        allowed_paths=("orchestra/agent_runtime",), excluded_paths=("src",),
        acceptance=(AcceptanceCriterion("A1", "all role gates pass", required_evidence),),
    )


class FakeRole:
    def __init__(self, result: RoleResult):
        self.result = result
        self.calls = 0

    async def run(self, task, context):
        self.calls += 1
        return self.result


class AgentExecutorTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = RunLedger(Path(self.temp.name) / "runs.jsonl")
        self.supervisor = Supervisor(self.ledger)
        self.queue = TaskQueue(self.supervisor)

    def tearDown(self):
        self.temp.cleanup()

    def pipeline(self, blocked_role: CanonicalRole | None = None):
        agents = {}
        for role in RolePipeline.ORDER:
            blocked = role is blocked_role
            agents[role] = FakeRole(RoleResult(
                role, RoleStatus.BLOCKED if blocked else RoleStatus.SUCCEEDED,
                f"{role.value} result",
                () if blocked else (f"{role.value} evidence",),
                blockers=("external blocker",) if blocked else (),
                approved=role in {CanonicalRole.REVIEW, CanonicalRole.TESTING} and not blocked,
            ))
        return RolePipeline(agents, self.ledger), agents

    async def test_runs_ready_task_through_all_states_and_evidence_gates(self):
        self.queue.enqueue(make_task())
        pipeline, agents = self.pipeline()
        result = await AgentExecutor(self.supervisor, self.queue, pipeline).run_next()
        self.assertEqual(result.state, TaskState.DONE)
        self.assertTrue(result.evidence)
        self.assertEqual(self.supervisor.tasks["exec-task"].state, TaskState.DONE)
        self.assertTrue(all(agent.calls == 1 for agent in agents.values()))

    async def test_blocked_review_stops_task_before_testing(self):
        self.queue.enqueue(make_task())
        pipeline, agents = self.pipeline(CanonicalRole.REVIEW)
        result = await AgentExecutor(self.supervisor, self.queue, pipeline).run_next()
        self.assertEqual(result.state, TaskState.BLOCKED)
        self.assertEqual(agents[CanonicalRole.TESTING].calls, 0)
        self.assertEqual(self.supervisor.tasks["exec-task"].state, TaskState.BLOCKED)

    async def test_blocked_architecture_role_blocks_from_execution_state(self):
        self.queue.enqueue(make_task())
        pipeline, _ = self.pipeline(CanonicalRole.ARCHITECTURE)
        result = await AgentExecutor(self.supervisor, self.queue, pipeline).run_next()
        self.assertEqual(result.state, TaskState.BLOCKED)


    async def test_missing_acceptance_evidence_prevents_done(self):
        self.queue.enqueue(make_task(required_evidence=("security scan",)))
        pipeline, _ = self.pipeline()
        result = await AgentExecutor(self.supervisor, self.queue, pipeline).run_next()
        self.assertEqual(result.state, TaskState.FAILED)
        self.assertEqual(self.supervisor.tasks["exec-task"].state, TaskState.FAILED)

    async def test_empty_queue_returns_none(self):
        pipeline, _ = self.pipeline()
        self.assertIsNone(await AgentExecutor(self.supervisor, self.queue, pipeline).run_next())

    async def test_nonqueued_task_cannot_be_reexecuted(self):
        self.queue.enqueue(make_task())
        pipeline, _ = self.pipeline()
        executor = AgentExecutor(self.supervisor, self.queue, pipeline)
        await executor.run_next()
        with self.assertRaises(ValueError):
            await executor.run_task("exec-task")

    async def test_executor_rejects_mismatched_supervisor_or_ledger(self):
        pipeline, _ = self.pipeline()
        other = Supervisor(RunLedger(Path(self.temp.name) / "other.jsonl"))
        with self.assertRaises(ValueError):
            AgentExecutor(other, self.queue, pipeline)


if __name__ == "__main__":
    unittest.main()
