"""Persistent, provider-independent task supervisor for the development agent."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any

from .ledger import LedgerCorruptionError, RunLedger
from .models import AgentTask, TaskState
from .state_machine import validate_transition


class DuplicateTaskError(ValueError):
    """Raised when a task id is reused for different task content."""


@dataclass(frozen=True)
class TaskRecord:
    task: AgentTask
    state: TaskState = TaskState.QUEUED
    reason: str = "created"
    evidence: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "task": self.task.to_dict(),
            "state": self.state.value,
            "reason": self.reason,
            "evidence": list(self.evidence),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "TaskRecord":
        return cls(
            task=AgentTask.from_dict(data["task"]),
            state=TaskState(data["state"]),
            reason=str(data.get("reason", "recovered")),
            evidence=tuple(str(x) for x in data.get("evidence", [])),
        )


class Supervisor:
    AUXILIARY_EVENT_TYPES = frozenset({
        "tool_denied", "tool_dry_run", "tool_started", "tool_failed", "tool_succeeded",
        "tool_budget_reserved", "role_started", "role_finished", "role_failed",
        "repair_attempt", "repair_blocked", "repair_resolved", "task_dependencies",
        "lesson_proposed", "lesson_verified", "lesson_superseded",
    })

    def __init__(self, ledger: RunLedger) -> None:
        self.ledger = ledger
        self._tasks: dict[str, TaskRecord] = {}

    @property
    def tasks(self) -> dict[str, TaskRecord]:
        return dict(self._tasks)

    def create_task(self, task: AgentTask) -> TaskRecord:
        existing = self._tasks.get(task.id)
        if existing is not None:
            if existing.task.to_dict() == task.to_dict():
                return existing
            raise DuplicateTaskError(f"task id {task.id!r} already exists with different content")
        record = TaskRecord(task=task)
        self.ledger.append("task_created", task.id, {"record": record.to_dict()})
        self._tasks[task.id] = record
        return record

    def transition(
        self,
        task_id: str,
        target: TaskState,
        *,
        reason: str,
        evidence: tuple[str, ...] = (),
    ) -> TaskRecord:
        if task_id not in self._tasks:
            raise KeyError(f"unknown task id: {task_id}")
        if not reason.strip():
            raise ValueError("transition reason must be non-empty")
        current = self._tasks[task_id]
        if current.state == target:
            return current
        validate_transition(current.state, target, evidence=evidence)
        updated = replace(current, state=target, reason=reason, evidence=evidence)
        self.ledger.append(
            "task_transition",
            task_id,
            {
                "from": current.state.value,
                "to": target.value,
                "reason": reason,
                "evidence": list(evidence),
            },
        )
        self._tasks[task_id] = updated
        return updated

    def checkpoint(self) -> None:
        events = self.ledger.read_events()
        self.ledger.write_snapshot(
            {
                "last_event_id": events[-1]["event_id"] if events else None,
                "tasks": {task_id: record.to_dict() for task_id, record in self._tasks.items()},
            }
        )

    @classmethod
    def recover(cls, ledger: RunLedger) -> "Supervisor":
        supervisor = cls(ledger)
        for event in ledger.read_events():
            task_id = str(event["task_id"])
            payload = event["payload"]
            if event["event_type"] == "task_created":
                try:
                    record = TaskRecord.from_dict(payload["record"])
                except (KeyError, TypeError, ValueError) as exc:
                    raise LedgerCorruptionError(f"invalid task_created event for task: {task_id}") from exc
                if record.task.id != task_id:
                    raise LedgerCorruptionError("task id does not match task_created event")
                existing = supervisor._tasks.get(task_id)
                if existing is not None and existing.task.to_dict() != record.task.to_dict():
                    raise LedgerCorruptionError(f"conflicting duplicate task event: {task_id}")
                supervisor._tasks.setdefault(task_id, record)
            elif event["event_type"] == "task_transition":
                if task_id not in supervisor._tasks:
                    raise LedgerCorruptionError(f"transition references unknown task: {task_id}")
                current = supervisor._tasks[task_id]
                if current.state.value != payload.get("from"):
                    raise LedgerCorruptionError(f"transition source mismatch for task: {task_id}")
                try:
                    target = TaskState(payload.get("to"))
                except (KeyError, ValueError, TypeError) as exc:
                    raise LedgerCorruptionError(f"unknown target state for task: {task_id}") from exc
                evidence = tuple(str(x) for x in payload.get("evidence", []))
                try:
                    validate_transition(current.state, target, evidence=evidence)
                except ValueError as exc:
                    raise LedgerCorruptionError(f"invalid persisted transition for task: {task_id}") from exc
                supervisor._tasks[task_id] = replace(
                    current,
                    state=target,
                    reason=str(payload.get("reason", "recovered")),
                    evidence=evidence,
                )
            elif event["event_type"] in cls.AUXILIARY_EVENT_TYPES:
                # Tool, role and repair subsystems share the append-only ledger.
                # Their events are recovered by their owning controllers.
                continue
            else:
                raise LedgerCorruptionError(f"unknown event type: {event['event_type']}")
        return supervisor
