from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from orchestra.agent_runtime.policy import ToolCapability, ToolRequest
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

    async def test_rejects_unsupported_operation_and_missing_update_target(self):
        with self.assertRaises(WorkspaceSecurityError):
            await self.adapter.execute(self.request("run_shell", "safe/hello.txt"))
        with self.assertRaises(FileNotFoundError):
            await self.adapter.execute(self.request("update_file", "safe/missing.txt", content="no create"))


if __name__ == "__main__":
    unittest.main()
