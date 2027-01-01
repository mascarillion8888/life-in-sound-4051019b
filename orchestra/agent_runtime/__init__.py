"""Development-only autonomous agent runtime primitives."""

from .ledger import LedgerCorruptionError, RunLedger
from .models import AcceptanceCriterion, AgentTask, TaskPriority, TaskSource, TaskState
from .policy import PolicyConfig, PolicyDecision, PolicyEngine, ToolCapability, ToolRegistry, ToolRequest, ToolResult, ToolSpec
from .state_machine import InvalidTransitionError, allowed_transitions, validate_transition
from .roles import CanonicalRole, PipelineResult, RolePipeline, RoleResult, RoleStatus
from .repair import FailureKind, RepairAction, RepairController, RepairDecision, RepairFailure
from .queue import QueueEntry, TaskQueue
from .lessons import Lesson, LessonStore
from .supervisor import DuplicateTaskError, Supervisor, TaskRecord
from .executor import AgentExecutor, ExecutionResult
from .workspace import WorkspaceAdapter, WorkspaceSecurityError

__all__ = [
    "AcceptanceCriterion",
    "AgentExecutor",
    "WorkspaceAdapter",
    "WorkspaceSecurityError",
    "ExecutionResult",
    "AgentTask",
    "CanonicalRole",
    "FailureKind",
    "DuplicateTaskError",
    "InvalidTransitionError",
    "LedgerCorruptionError",
    "RunLedger",
    "PolicyConfig",
    "PolicyDecision",
    "PolicyEngine",
    "Lesson",
    "LessonStore",
    "PipelineResult",
    "QueueEntry",
    "TaskQueue",
    "RepairAction",
    "RepairController",
    "RepairDecision",
    "RepairFailure",
    "RolePipeline",
    "RoleResult",
    "RoleStatus",
    "Supervisor",
    "ToolCapability",
    "ToolRegistry",
    "ToolRequest",
    "ToolResult",
    "ToolSpec",
    "TaskPriority",
    "TaskRecord",
    "TaskSource",
    "TaskState",
    "allowed_transitions",
    "validate_transition",
]
