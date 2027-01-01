"""Deterministic orchestration of queued tasks through the role pipeline."""

from __future__ import annotations

from dataclasses import dataclass

from .models import TaskState
from .queue import TaskQueue
from .roles import CanonicalRole, RolePipeline, RoleStatus
from .supervisor import Supervisor


@dataclass(frozen=True)
class ExecutionResult:
    task_id: str
    state: TaskState
    reason: str
    evidence: tuple[str, ...] = ()


class AgentExecutor:
    """Run one ready task through preflight, role pipeline and evidence gates.

    This executor is provider-independent. It does not create a scheduler,
    invoke model providers, or grant tool capabilities.
    """

    def __init__(self, supervisor: Supervisor, queue: TaskQueue, pipeline: RolePipeline) -> None:
        if queue.supervisor is not supervisor:
            raise ValueError("queue and executor must share the same supervisor")
        if pipeline.ledger is not supervisor.ledger:
            raise ValueError("pipeline and executor must share the supervisor ledger")
        self.supervisor = supervisor
        self.queue = queue
        self.pipeline = pipeline

    async def run_next(self) -> ExecutionResult | None:
        record = self.queue.next_ready()
        if record is None:
            return None
        return await self.run_task(record.task.id)

    async def run_task(self, task_id: str) -> ExecutionResult:
        record = self.supervisor.tasks.get(task_id)
        if record is None:
            raise KeyError(f"unknown task id: {task_id}")
        if record.state is not TaskState.QUEUED:
            raise ValueError("executor accepts only queued tasks")
        if task_id in self.queue.blocked_by_dependency():
            raise ValueError("task is blocked by an unsuccessful dependency")
        if self.queue.next_ready() is None or self.queue.next_ready().task.id != task_id:
            raise ValueError("task is not the next ready queue entry")

        self.supervisor.transition(task_id, TaskState.PREFLIGHT, reason="trusted task record and queue scope verified")
        self.supervisor.transition(task_id, TaskState.PLANNING, reason="preflight accepted; role plan begins")
        self.supervisor.transition(task_id, TaskState.EXECUTING, reason="architecture and coding roles begin")

        try:
            result = await self.pipeline.run(record.task)
        except Exception as exc:
            reason = type(exc).__name__
            self.supervisor.transition(task_id, TaskState.FAILED, reason=f"executor failure: {reason}")
            return ExecutionResult(task_id, TaskState.FAILED, reason)

        evidence = tuple(
            item
            for role_result in result.results
            for item in role_result.evidence
            if item.strip()
        )
        if result.status is not RoleStatus.SUCCEEDED:
            if result.stopped_at in {CanonicalRole.REVIEW, CanonicalRole.TESTING}:
                self.supervisor.transition(task_id, TaskState.REVIEWING, reason="implementation reached independent review")
            if result.stopped_at is CanonicalRole.TESTING:
                self.supervisor.transition(task_id, TaskState.VERIFYING, reason="review passed; independent testing started")
            target = TaskState.BLOCKED if result.status is RoleStatus.BLOCKED else TaskState.FAILED
            reason = result.reason or f"{result.status.value} at {result.stopped_at.value if result.stopped_at else 'role pipeline'}"
            self.supervisor.transition(task_id, target, reason=reason, evidence=evidence)
            return ExecutionResult(task_id, target, reason, evidence)

        self.supervisor.transition(task_id, TaskState.REVIEWING, reason="implementation completed; independent review recorded")
        self.supervisor.transition(task_id, TaskState.VERIFYING, reason="review approved; independent testing recorded")
        if not evidence:
            reason = "role pipeline succeeded without usable evidence"
            self.supervisor.transition(task_id, TaskState.FAILED, reason=reason)
            return ExecutionResult(task_id, TaskState.FAILED, reason)
        missing_acceptance_evidence = tuple(
            required
            for criterion in record.task.acceptance
            for required in criterion.evidence_required
            if not any(required.casefold() in item.casefold() for item in evidence)
        )
        if missing_acceptance_evidence:
            reason = "required acceptance evidence is missing"
            self.supervisor.transition(task_id, TaskState.FAILED, reason=reason, evidence=evidence)
            return ExecutionResult(task_id, TaskState.FAILED, reason, evidence)
        self.supervisor.transition(task_id, TaskState.CHECKPOINTED, reason="all acceptance criteria and four role gates have evidence", evidence=evidence)
        self.supervisor.transition(task_id, TaskState.DONE, reason="acceptance pipeline completed", evidence=evidence)
        return ExecutionResult(task_id, TaskState.DONE, "acceptance pipeline completed", evidence)
