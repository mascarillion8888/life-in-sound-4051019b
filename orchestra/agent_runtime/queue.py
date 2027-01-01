"""Persistent dependency-aware task queue (A5)."""
from __future__ import annotations
from dataclasses import dataclass
from .models import AgentTask, TaskPriority, TaskState
from .supervisor import Supervisor, TaskRecord

@dataclass(frozen=True)
class QueueEntry:
    task_id: str
    depends_on: tuple[str, ...] = ()

class TaskQueue:
    PRIORITY_ORDER = {TaskPriority.P0: 0, TaskPriority.P1: 1, TaskPriority.P2: 2}
    def __init__(self, supervisor: Supervisor) -> None:
        self.supervisor = supervisor
        self.ledger = supervisor.ledger
        self._dependencies: dict[str, tuple[str, ...]] = {}
        self._recover()
    def _recover(self) -> None:
        for event in self.ledger.read_events():
            if event["event_type"] != "task_dependencies":
                continue
            task_id = event["task_id"]
            if task_id not in self.supervisor.tasks:
                raise ValueError(f"dependency event references unknown task: {task_id}")
            dependencies = tuple(str(x) for x in event["payload"].get("depends_on", []))
            if any(dep not in self.supervisor.tasks for dep in dependencies):
                raise ValueError(f"task dependency references unknown task: {task_id}")
            self._dependencies[task_id] = dependencies
    def enqueue(self, task: AgentTask, *, depends_on: tuple[str, ...] = ()) -> TaskRecord:
        if task.id in depends_on or len(set(depends_on)) != len(depends_on):
            raise ValueError("task dependencies must be unique and cannot include itself")
        for dependency in depends_on:
            if dependency not in self.supervisor.tasks:
                raise KeyError(f"unknown dependency: {dependency}")
        existing = self._dependencies.get(task.id)
        if existing is not None and existing != depends_on:
            raise ValueError("task dependencies are immutable after enqueue")
        record = self.supervisor.create_task(task)
        if existing is None:
            self.ledger.append("task_dependencies", task.id, {"depends_on": list(depends_on)})
            self._dependencies[task.id] = depends_on
        return record
    def next_ready(self) -> TaskRecord | None:
        records = self.supervisor.tasks
        ready = [
            record for task_id, record in records.items()
            if record.state is TaskState.QUEUED
            and all(records[dep].state is TaskState.DONE for dep in self._dependencies.get(task_id, ()))
        ]
        if not ready:
            return None
        ready.sort(key=lambda item: (self.PRIORITY_ORDER[item.task.priority], item.task.id))
        return ready[0]
    def blocked_by_dependency(self) -> tuple[str, ...]:
        records = self.supervisor.tasks
        return tuple(
            task_id for task_id, record in records.items()
            if record.state is TaskState.QUEUED
            and any(records[dep].state in {TaskState.BLOCKED, TaskState.FAILED} for dep in self._dependencies.get(task_id, ()))
        )
