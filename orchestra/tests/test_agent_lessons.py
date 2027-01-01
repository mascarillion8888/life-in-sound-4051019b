from __future__ import annotations
import tempfile, unittest
from pathlib import Path
from orchestra.agent_runtime import RunLedger
from orchestra.agent_runtime.lessons import Lesson, LessonStore

def lesson(lesson_id, correction="use exact format"):
    return Lesson(lesson_id, "ci", "prettier failure", "formatter mismatch", correction, ("review-1", "test-1", "ci-run-1", "commit-2"), ("lint", "format"))

class LessonStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "runs.jsonl"
        self.store = LessonStore(RunLedger(self.path))
    def tearDown(self):
        self.temp.cleanup()
    def test_candidate_hidden_until_independently_verified(self):
        self.store.propose("task-1", lesson("L1"))
        self.assertEqual(self.store.search("prettier"), ())
        with self.assertRaises(ValueError):
            self.store.verify("task-1", "L1", reviewer_evidence="review", tester_evidence=" ")
        self.store.verify("task-1", "L1", reviewer_evidence="review-1", tester_evidence="test-1")
        self.assertEqual(self.store.search("prettier", scope="ci")[0].lesson_id, "L1")
    def test_same_evidence_cannot_satisfy_both_review_and_test(self):
        self.store.propose("task-1", lesson("L1"))
        with self.assertRaises(ValueError):
            self.store.verify("task-1", "L1", reviewer_evidence="same", tester_evidence="same")

    def test_restart_restores_verified_lessons(self):
        self.store.propose("task-1", lesson("L1"))
        self.store.verify("task-1", "L1", reviewer_evidence="review-1", tester_evidence="test-1")
        recovered = LessonStore(RunLedger(self.path))
        self.assertEqual(recovered.search("formatter mismatch")[0].lesson_id, "L1")
    def test_supersede_hides_old_lesson(self):
        self.store.propose("task-1", lesson("L1"))
        self.store.propose("task-2", lesson("L2", "pin prettier version"))
        self.store.verify("task-1", "L1", reviewer_evidence="review-1", tester_evidence="test-1")
        self.store.verify("task-2", "L2", reviewer_evidence="review-1", tester_evidence="test-1")
        self.store.supersede("task-2", "L1", "L2")
        self.assertEqual([x.lesson_id for x in self.store.search("prettier")], ["L2"])
    def test_proposal_requires_two_distinct_evidence_refs(self):
        with self.assertRaises(ValueError):
            Lesson("L1", "ci", "symptom", "cause", "fix", ("same", "same"))
    def test_duplicate_id_with_different_content_is_rejected(self):
        self.store.propose("task-1", lesson("L1"))
        with self.assertRaises(ValueError):
            self.store.propose("task-2", lesson("L1", "different fix"))
    def test_supersede_requires_verified_replacement(self):
        self.store.propose("task-1", lesson("L1"))
        self.store.propose("task-2", lesson("L2"))
        self.store.verify("task-1", "L1", reviewer_evidence="review-1", tester_evidence="test-1")
        with self.assertRaises(ValueError):
            self.store.supersede("task-1", "L1", "L2")

if __name__ == "__main__":
    unittest.main()
