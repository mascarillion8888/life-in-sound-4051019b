"""Provider-independent task models for the development agent runtime."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any


class TaskState(str, Enum):
    QUEUED = "QUEUED"
    PREFLIGHT = "PREFLIGHT"
    PLANNING = "PLANNING"
    EXECUTING = "EXECUTING"
    REVIEWING = "REVIEWING"
    VERIFYING = "VERIFYING"
    REPAIRING = "REPAIRING"
    CHECKPOINTED = "CHECKPOINTED"
    BLOCKED = "BLOCKED"
    FAILED = "FAILED"
    DONE = "DONE"


class TaskPriority(str, Enum):
    P0 = "P0"
    P1 = "P1"
    P2 = "P2"


class TaskSource(str, Enum):
    USER = "user"
    ROADMAP = "roadmap"
    INCIDENT = "incident"
    SCHEDULED = "scheduled"


@dataclass(frozen=True)
class AcceptanceCriterion:
    id: str
    criterion: str
    evidence_required: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not self.id.strip() or not self.criterion.strip():
            raise ValueError("acceptance criterion id and text must be non-empty")

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "criterion": self.criterion,
            "evidence_required": list(self.evidence_required),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AcceptanceCriterion":
        return cls(
            id=str(data["id"]),
            criterion=str(data["criterion"]),
            evidence_required=tuple(str(x) for x in data.get("evidence_required", [])),
        )


@dataclass(frozen=True)
class AgentTask:
    id: str
    title: str
    source: TaskSource
    priority: TaskPriority
    baseline_branch: str
    baseline_sha: str
    allowed_paths: tuple[str, ...]
    excluded_paths: tuple[str, ...]
    acceptance: tuple[AcceptanceCriterion, ...]
    max_repair_attempts: int = 3
    deadline_ms: int = 1_800_000
    max_tool_calls: int = 100

    def __post_init__(self) -> None:
        required = (self.id, self.title, self.baseline_branch, self.baseline_sha)
        if any(not value.strip() for value in required):
            raise ValueError("task id, title, baseline branch and SHA must be non-empty")
        if not self.acceptance:
            raise ValueError("a task must define at least one acceptance criterion")
        if not self.allowed_paths:
            raise ValueError("a task must define at least one allowed path")
        if self.max_repair_attempts < 0 or self.deadline_ms <= 0 or self.max_tool_calls <= 0:
            raise ValueError("task limits must be positive (repair attempts may be zero)")
        if set(self.allowed_paths) & set(self.excluded_paths):
            raise ValueError("a path cannot be both allowed and excluded")

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "source": self.source.value,
            "priority": self.priority.value,
            "baseline_branch": self.baseline_branch,
            "baseline_sha": self.baseline_sha,
            "allowed_paths": list(self.allowed_paths),
            "excluded_paths": list(self.excluded_paths),
            "acceptance": [item.to_dict() for item in self.acceptance],
            "max_repair_attempts": self.max_repair_attempts,
            "deadline_ms": self.deadline_ms,
            "max_tool_calls": self.max_tool_calls,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AgentTask":
        return cls(
            id=str(data["id"]),
            title=str(data["title"]),
            source=TaskSource(data["source"]),
            priority=TaskPriority(data["priority"]),
            baseline_branch=str(data["baseline_branch"]),
            baseline_sha=str(data["baseline_sha"]),
            allowed_paths=tuple(str(x) for x in data.get("allowed_paths", [])),
            excluded_paths=tuple(str(x) for x in data.get("excluded_paths", [])),
            acceptance=tuple(AcceptanceCriterion.from_dict(x) for x in data["acceptance"]),
            max_repair_attempts=int(data.get("max_repair_attempts", 3)),
            deadline_ms=int(data.get("deadline_ms", 1_800_000)),
            max_tool_calls=int(data.get("max_tool_calls", 100)),
        )
