from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime import AcceptanceCriterion, AgentTask, RunLedger, Supervisor, TaskPriority, TaskSource
from orchestra.agent_runtime.policy import PolicyEngine, ToolCapability, ToolRegistry, ToolRequest, ToolSpec
from orchestra.agent_runtime.workspace import WorkspaceAdapter, WorkspaceSecurityError


class WorkspaceAdapterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "workspace"
        self.root.mkdir()
        (self.root / "safe").mkdir()
        (self.root / "safe" / "hello.txt").write_text("hello", encoding="utf-8")
        self.outside = Path(self.temp.name) / "outside.txt"
        self.outside.write_text("outside-secret", encoding="utf-8")
        self.adapter = WorkspaceAdapter(self.root)

    def tearDown(self):
        self.adapter.close()
        self.temp.cleanup()

    def request(self, operation: str, path: str, **arguments):
        return ToolRequest(
            tool="workspace", operation=operation, target="workspace:test",
            capability=ToolCapability.READ, arguments={"path": path, **arguments},
        )

    def test_reports_actual_git_branch_for_pinned_workspace(self):
        checkout = Path(self.temp.name) / "git-checkout"
        subprocess.run(
            ["git", "init", "--quiet", "--initial-branch=feat/verified", str(checkout)],
            check=True,
            capture_output=True,
            text=True,
        )
        with WorkspaceAdapter(checkout) as workspace:
            self.assertEqual(workspace.current_branch(), "feat/verified")

    def test_git_identity_uses_pinned_root_after_path_replacement(self):
        checkout = Path(self.temp.name) / "pinned-checkout"
        checkout.mkdir()
        subprocess.run(
            ["git", "init", "--quiet", "--initial-branch=feat/pinned", str(checkout)],
            check=True,
            capture_output=True,
            text=True,
        )
        workspace = WorkspaceAdapter(checkout)
        try:
            moved = Path(self.temp.name) / "moved-checkout"
            checkout.rename(moved)
            checkout.mkdir()
            subprocess.run(
                ["git", "init", "--quiet", "--initial-branch=feat/replacement", str(checkout)],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(workspace.current_branch(), "feat/pinned")
        finally:
            workspace.close()

    def test_git_identity_fails_closed_for_non_git_workspace(self):
        self.assertIsNone(self.adapter.current_branch())

    async def test_reads_and_lists_workspace_files(self):
        self.assertEqual(await self.adapter.execute(self.request("read_file", "safe/hello.txt")), "hello")
        self.assertEqual(await self.adapter.execute(self.request("list_directory", "safe")), ["hello.txt"])

    async def test_writes_creates_updates_and_deletes_regular_files(self):
        await self.adapter.execute(self.request("create_file", "safe/new.txt", content="first"))
        await self.adapter.execute(self.request("update_file", "safe/new.txt", content="second"))
        self.assertEqual(await self.adapter.execute(self.request("read_file", "safe/new.txt")), "second")
        await self.adapter.execute(self.request("delete_file", "safe/new.txt"))
        self.assertFalse((self.root / "safe" / "new.txt").exists())

    async def test_rejects_noncanonical_and_absolute_paths(self):
        for path in ("../outside.txt", "/etc/passwd", "safe//hello.txt", "safe\\hello.txt", "C:/secret"):
            with self.subTest(path=path):
                with self.assertRaises(WorkspaceSecurityError):
                    await self.adapter.execute(self.request("read_file", path))

    async def test_rejects_symlinked_parent_and_final_file(self):
        (self.root / "linked-dir").symlink_to(Path(self.temp.name), target_is_directory=True)
        (self.root / "linked-file").symlink_to(self.outside)
        with self.assertRaises(OSError):
            await self.adapter.execute(self.request("read_file", "linked-dir/outside.txt"))
        with self.assertRaises(OSError):
            await self.adapter.execute(self.request("read_file", "linked-file"))
        self.assertEqual(self.outside.read_text(encoding="utf-8"), "outside-secret")

    async def test_rejects_hardlinked_files(self):
        hardlink = self.root / "hardlink.txt"
        os.link(self.outside, hardlink)
        with self.assertRaises(WorkspaceSecurityError):
            await self.adapter.execute(self.request("read_file", "hardlink.txt"))
        self.assertEqual(self.outside.read_text(encoding="utf-8"), "outside-secret")

    async def test_rejects_hardlinked_write_without_truncating_external_target(self):
        hardlink = self.root / "hardlink-write.txt"
        os.link(self.outside, hardlink)
        for operation in ("write_file", "update_file"):
            with self.subTest(operation=operation):
                with self.assertRaises(WorkspaceSecurityError):
                    await self.adapter.execute(self.request(operation, "hardlink-write.txt", content="overwritten"))
                self.assertEqual(self.outside.read_text(encoding="utf-8"), "outside-secret")

    async def test_registry_enforces_task_scope_before_workspace_adapter(self):
        ledger = RunLedger(Path(self.temp.name) / "registry.jsonl")
        supervisor = Supervisor(ledger)
        task = AgentTask(
            id="workspace-task", title="Scoped workspace read", source=TaskSource.USER,
            priority=TaskPriority.P1, baseline_branch="feat/workspace", baseline_sha="abc123",
            allowed_paths=("safe",), excluded_paths=("safe/private",),
            acceptance=(AcceptanceCriterion("A1", "read only scoped files"),),
        )
        supervisor.create_task(task)
        registry = ToolRegistry(
            PolicyEngine(), ledger,
            task_resolver=lambda task_id: supervisor.tasks.get(task_id).task
            if task_id in supervisor.tasks else None,
        )
        registry.register(ToolSpec("workspace", {"read_file": ToolCapability.READ}), self.adapter)
        allowed = await registry.invoke(
            "workspace-task",
            ToolRequest("workspace", "read_file", "workspace:test", ToolCapability.READ,
                        arguments={"path": "safe/hello.txt"}),
        )
        denied = await registry.invoke(
            "workspace-task",
            ToolRequest("workspace", "read_file", "workspace:test", ToolCapability.READ,
                        arguments={"path": "outside.txt"}),
        )
        self.assertEqual(allowed.status, "success")
        self.assertEqual(allowed.data, "hello")
        self.assertEqual(denied.status, "denied")

    async def test_rejects_unsupported_operation_and_missing_update_target(self):
        with self.assertRaises(WorkspaceSecurityError):
            await self.adapter.execute(self.request("run_shell", "safe/hello.txt"))
        with self.assertRaises(FileNotFoundError):
            await self.adapter.execute(self.request("update_file", "safe/missing.txt", content="no create"))


if __name__ == "__main__":
    unittest.main()
