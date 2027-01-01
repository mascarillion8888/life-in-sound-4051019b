"""Bounded self-correction decisions with durable attempt memory (A4)."""
from __future__ import annotations
import threading
from dataclasses import dataclass
from enum import Enum
from .ledger import RunLedger

class FailureKind(str, Enum):
    TRANSIENT = "transient"
    VALIDATION = "validation"
    UNKNOWN = "unknown"
    PERMISSION = "permission"
    CREDENTIAL = "credential"
    QUOTA = "quota"

class RepairAction(str, Enum):
    RETRY = "retry"
    REPLAN = "replan"
    BLOCK = "block"

@dataclass(frozen=True)
class RepairFailure:
    fingerprint: str
    evidence_digest: str
    approach_id: str
    kind: FailureKind

    def __post_init__(self) -> None:
        if not self.fingerprint.strip() or not self.evidence_digest.strip() or not self.approach_id.strip():
            raise ValueError("repair fingerprint, evidence digest and approach id must be non-empty")

@dataclass(frozen=True)
class RepairDecision:
    action: RepairAction
    attempt: int
    reason: str

class RepairController:
    """Never repeats an unchanged failed approach and never retries hard blockers."""
    HARD_BLOCKERS = frozenset({FailureKind.PERMISSION, FailureKind.CREDENTIAL, FailureKind.QUOTA})

    def __init__(self, ledger: RunLedger, *, max_attempts: int = 3) -> None:
        if max_attempts < 1:
            raise ValueError("max_attempts must be positive")
        self.ledger = ledger
        self.max_attempts = max_attempts
        self._lock = threading.Lock()
        self._attempts: dict[tuple[str, str], list[tuple[str, str]]] = {}
        self._recover()

    def _recover(self) -> None:
        for event in self.ledger.read_events():
            if event["event_type"] == "repair_attempt":
                payload = event["payload"]
                key = (event["task_id"], str(payload["fingerprint"]))
                self._attempts.setdefault(key, []).append((str(payload["evidence_digest"]), str(payload["approach_id"])))
            elif event["event_type"] == "repair_resolved":
                payload = event["payload"]
                self._attempts.pop((event["task_id"], str(payload["fingerprint"])), None)

    def decide(self, task_id: str, failure: RepairFailure) -> RepairDecision:
        key = (task_id, failure.fingerprint)
        if failure.kind in self.HARD_BLOCKERS:
            reason = f"{failure.kind.value} requires external intervention"
            self.ledger.append("repair_blocked", task_id, {
                "fingerprint": failure.fingerprint, "failure_kind": failure.kind.value, "reason": reason,
            })
            return RepairDecision(RepairAction.BLOCK, 0, reason)
        with self._lock:
            attempts = self._attempts.setdefault(key, [])
            next_attempt = len(attempts) + 1
            if attempts and attempts[-1] == (failure.evidence_digest, failure.approach_id):
                reason = "same evidence and repair approach already failed"
                self.ledger.append("repair_blocked", task_id, {"fingerprint": failure.fingerprint, "reason": reason})
                return RepairDecision(RepairAction.BLOCK, len(attempts), reason)
            if len(attempts) >= self.max_attempts:
                reason = "repair attempt limit reached"
                self.ledger.append("repair_blocked", task_id, {"fingerprint": failure.fingerprint, "reason": reason})
                return RepairDecision(RepairAction.BLOCK, len(attempts), reason)
            action = RepairAction.RETRY if failure.kind is FailureKind.TRANSIENT else RepairAction.REPLAN
            self.ledger.append("repair_attempt", task_id, {
                "fingerprint": failure.fingerprint, "evidence_digest": failure.evidence_digest,
                "approach_id": failure.approach_id, "failure_kind": failure.kind.value, "attempt": next_attempt,
            })
            attempts.append((failure.evidence_digest, failure.approach_id))
            return RepairDecision(action, next_attempt, "bounded repair attempt authorized")

    def resolve(self, task_id: str, fingerprint: str, *, evidence: str) -> None:
        if not evidence.strip():
            raise ValueError("resolution requires evidence")
        with self._lock:
            self.ledger.append("repair_resolved", task_id, {"fingerprint": fingerprint, "evidence": evidence})
            self._attempts.pop((task_id, fingerprint), None)

    def attempts_for(self, task_id: str, fingerprint: str) -> int:
        with self._lock:
            return len(self._attempts.get((task_id, fingerprint), []))
