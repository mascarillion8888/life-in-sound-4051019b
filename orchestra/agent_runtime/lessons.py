"""Evidence-gated, append-only verified lesson store (A6)."""
from __future__ import annotations
from dataclasses import dataclass
from .ledger import RunLedger

@dataclass(frozen=True)
class Lesson:
    lesson_id: str
    scope: str
    symptom: str
    root_cause: str
    correction: str
    evidence_refs: tuple[str, ...]
    tags: tuple[str, ...] = ()
    def __post_init__(self) -> None:
        if any(not x.strip() for x in (self.lesson_id, self.scope, self.symptom, self.root_cause, self.correction)):
            raise ValueError("lesson fields must be non-empty")
        if len(set(self.evidence_refs)) < 2 or any(not x.strip() for x in self.evidence_refs):
            raise ValueError("a lesson requires at least two distinct evidence references")

class LessonStore:
    def __init__(self, ledger: RunLedger) -> None:
        self.ledger = ledger
        self._lessons: dict[str, Lesson] = {}
        self._verified: set[str] = set()
        self._superseded: set[str] = set()
        self._recover()
    def _recover(self) -> None:
        for event in self.ledger.read_events():
            payload = event["payload"]
            if event["event_type"] == "lesson_proposed":
                lesson = Lesson(
                    lesson_id=str(payload["lesson_id"]), scope=str(payload["scope"]),
                    symptom=str(payload["symptom"]), root_cause=str(payload["root_cause"]),
                    correction=str(payload["correction"]), evidence_refs=tuple(payload["evidence_refs"]),
                    tags=tuple(payload.get("tags", [])),
                )
                self._lessons[lesson.lesson_id] = lesson
            elif event["event_type"] == "lesson_verified":
                lesson_id = str(payload["lesson_id"])
                if lesson_id not in self._lessons:
                    raise ValueError(f"verified lesson has no proposal: {lesson_id}")
                self._verified.add(lesson_id)
            elif event["event_type"] == "lesson_superseded":
                lesson_id = str(payload["lesson_id"])
                if lesson_id not in self._lessons:
                    raise ValueError(f"superseded lesson has no proposal: {lesson_id}")
                self._superseded.add(lesson_id)
    def propose(self, task_id: str, lesson: Lesson) -> None:
        if lesson.lesson_id in self._lessons:
            if self._lessons[lesson.lesson_id] == lesson:
                return
            raise ValueError("lesson id already exists with different content")
        self.ledger.append("lesson_proposed", task_id, {
            "lesson_id": lesson.lesson_id, "scope": lesson.scope, "symptom": lesson.symptom,
            "root_cause": lesson.root_cause, "correction": lesson.correction,
            "evidence_refs": list(lesson.evidence_refs), "tags": list(lesson.tags),
        })
        self._lessons[lesson.lesson_id] = lesson
    def verify(self, task_id: str, lesson_id: str, *, reviewer_evidence: str, tester_evidence: str) -> None:
        if lesson_id not in self._lessons:
            raise KeyError(lesson_id)
        if not reviewer_evidence.strip() or not tester_evidence.strip() or reviewer_evidence.strip() == tester_evidence.strip():
            raise ValueError("distinct reviewer and tester evidence are required")
        lesson = self._lessons[lesson_id]
        if reviewer_evidence not in lesson.evidence_refs or tester_evidence not in lesson.evidence_refs:
            raise ValueError("reviewer and tester evidence must reference the lesson recorded evidence")
        if lesson_id not in self._verified:
            self.ledger.append("lesson_verified", task_id, {
                "lesson_id": lesson_id, "reviewer_evidence": reviewer_evidence, "tester_evidence": tester_evidence,
            })
            self._verified.add(lesson_id)
    def supersede(self, task_id: str, lesson_id: str, replacement_id: str) -> None:
        if lesson_id not in self._verified or replacement_id not in self._verified:
            raise ValueError("only verified lessons can supersede one another")
        self.ledger.append("lesson_superseded", task_id, {"lesson_id": lesson_id, "replacement_id": replacement_id})
        self._superseded.add(lesson_id)
    def search(self, query: str, *, scope: str | None = None) -> tuple[Lesson, ...]:
        terms = query.casefold().split()
        found = []
        for lesson_id in self._verified - self._superseded:
            lesson = self._lessons[lesson_id]
            if scope is not None and lesson.scope != scope:
                continue
            haystack = " ".join((lesson.symptom, lesson.root_cause, lesson.correction, *lesson.tags)).casefold()
            if all(term in haystack for term in terms):
                found.append(lesson)
        return tuple(sorted(found, key=lambda item: item.lesson_id))
