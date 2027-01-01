from __future__ import annotations
import tempfile, unittest
from pathlib import Path
from orchestra.agent_runtime import AcceptanceCriterion, AgentTask, RunLedger, Supervisor, TaskPriority, TaskSource, TaskState
from orchestra.agent_runtime.queue import TaskQueue

def task(task_id, priority=TaskPriority.P1):
    return AgentTask(task_id, task_id, TaskSource.USER, priority, "feat/test", "abc123", ("orchestra",), ("src",), (AcceptanceCriterion("A", "done", ("CI",)),))

class TaskQueueTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.ledger = RunLedger(Path(self.temp.name) / "runs.jsonl")
        self.supervisor = Supervisor(self.ledger)
        self.queue = TaskQueue(self.supervisor)
    def tearDown(self):
        self.temp.cleanup()
    def test_priority_selects_highest_ready_task(self):
        self.queue.enqueue(task("p1", TaskPriority.P1))
        self.queue.enqueue(task("p0", TaskPriority.P0))
        self.assertEqual(self.queue.next_ready().task.id, "p0")
    def test_dependency_blocks_until_parent_done(self):
        self.queue.enqueue(task("parent"))
        self.queue.enqueue(task("child", TaskPriority.P0), depends_on=("parent",))
        self.assertEqual(self.queue.next_ready().task.id, "parent")
        for state, reason, evidence in [
            (TaskState.PREFLIGHT, "start", ()), (TaskState.PLANNING, "plan", ()),
            (TaskState.EXECUTING, "execute", ()), (TaskState.REVIEWING, "review", ()),
            (TaskState.VERIFYING, "verify", ()), (TaskState.CHECKPOINTED, "checkpoint", ("CI passed",)),
            (TaskState.DONE, "done", ("review and test passed",)),
        ]:
            self.supervisor.transition("parent", state, reason=reason, evidence=evidence)
        self.assertEqual(self.queue.next_ready().task.id, "child")
    def test_failed_dependency_marks_child_blocked(self):
        self.queue.enqueue(task("parent"))
        self.queue.enqueue(task("child"), depends_on=("parent",))
        self.supervisor.transition("parent", TaskState.PREFLIGHT, reason="start")
        self.supervisor.transition("parent", TaskState.BLOCKED, reason="credential missing")
        self.assertEqual(self.queue.blocked_by_dependency(), ("child",))
        self.assertIsNone(self.queue.next_ready())
    def test_unknown_dependency_is_rejected(self):
        with self.assertRaises(KeyError):
            self.queue.enqueue(task("child"), depends_on=("missing",))
    def test_dependencies_are_immutable(self):
        self.queue.enqueue(task("parent"))
        self.queue.enqueue(task("other"))
        self.queue.enqueue(task("child"), depends_on=("parent",))
        with self.assertRaises(ValueError):
            self.queue.enqueue(task("child"), depends_on=("other",))
    def test_dependency_queue_recovers_after_restart(self):
        self.queue.enqueue(task("parent"))
        self.queue.enqueue(task("child"), depends_on=("parent",))
        recovered = Supervisor.recover(RunLedger(self.ledger.path))
        queue = TaskQueue(recovered)
        self.assertEqual(queue.next_ready().task.id, "parent")
        self.assertEqual(queue._dependencies["child"], ("parent",))

if __name__ == "__main__":
    unittest.main()
