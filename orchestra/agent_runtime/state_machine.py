"""Deterministic task state transitions; no model/provider dependency."""

from __future__ import annotations

from .models import TaskState


class InvalidTransitionError(ValueError):
    """Raised when a task attempts a forbidden state transition."""


_ALLOWED: dict[TaskState, frozenset[TaskState]] = {
    TaskState.QUEUED: frozenset({TaskState.PREFLIGHT, TaskState.FAILED}),
    TaskState.PREFLIGHT: frozenset({TaskState.PLANNING, TaskState.BLOCKED, TaskState.FAILED}),
    TaskState.PLANNING: frozenset({TaskState.EXECUTING, TaskState.BLOCKED, TaskState.FAILED}),
    TaskState.EXECUTING: frozenset({TaskState.REVIEWING, TaskState.BLOCKED, TaskState.FAILED}),
    TaskState.REVIEWING: frozenset({TaskState.VERIFYING, TaskState.REPAIRING, TaskState.BLOCKED, TaskState.FAILED}),
    TaskState.VERIFYING: frozenset({TaskState.CHECKPOINTED, TaskState.REPAIRING, TaskState.BLOCKED, TaskState.FAILED}),
    TaskState.REPAIRING: frozenset({TaskState.EXECUTING, TaskState.BLOCKED, TaskState.FAILED}),
    TaskState.CHECKPOINTED: frozenset({TaskState.DONE}),
    TaskState.BLOCKED: frozenset({TaskState.QUEUED, TaskState.PREFLIGHT}),
    TaskState.FAILED: frozenset(),
    TaskState.DONE: frozenset(),
}


def validate_transition(
    current: TaskState,
    target: TaskState,
    *,
    evidence: tuple[str, ...] = (),
) -> None:
    if target not in _ALLOWED[current]:
        raise InvalidTransitionError(f"transition {current.value} -> {target.value} is not allowed")
    if target in {TaskState.CHECKPOINTED, TaskState.DONE} and not any(
        isinstance(item, str) and item.strip() for item in evidence
    ):
        raise InvalidTransitionError(f"transition to {target.value} requires evidence")


def allowed_transitions(state: TaskState) -> tuple[TaskState, ...]:
    return tuple(sorted(_ALLOWED[state], key=lambda item: item.value))
