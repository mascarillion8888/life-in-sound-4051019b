"""Filesystem adapter with descriptor-relative, no-follow path resolution."""

from __future__ import annotations

import os
import stat
import subprocess
from pathlib import Path
from typing import Any

from .policy import ToolRequest


class WorkspaceSecurityError(PermissionError):
    """Raised when a workspace path cannot be proven to stay inside its root."""


class WorkspaceAdapter:
    """Small UTF-8 workspace adapter resistant to symlink traversal and swaps.

    Every path component is opened relative to an already-open directory
    descriptor with O_NOFOLLOW. Platforms without the required primitives fail
    closed rather than falling back to race-prone path resolution.
    """

    MAX_FILE_BYTES = 2 * 1024 * 1024
    OPERATIONS = frozenset({"read_file", "write_file", "create_file", "update_file", "delete_file", "list_directory"})

    def __init__(self, root: str | os.PathLike[str]) -> None:
        required = (os.open, os.stat, os.unlink)
        if not hasattr(os, "O_NOFOLLOW") or not hasattr(os, "O_DIRECTORY"):
            raise WorkspaceSecurityError("platform lacks no-follow directory primitives")
        if any(fn not in os.supports_dir_fd for fn in required):
            raise WorkspaceSecurityError("platform lacks descriptor-relative filesystem operations")
        self.root = Path(root).resolve(strict=True)
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        self._root_fd = os.open(self.root, flags)
        if not stat.S_ISDIR(os.fstat(self._root_fd).st_mode):
            os.close(self._root_fd)
            raise WorkspaceSecurityError("workspace root is not a directory")

    def current_branch(self) -> str | None:
        """Return the real symbolic Git branch for this pinned workspace, or None.

        Detached HEAD, missing Git metadata, unavailable Git, and command failures
        all fail closed. The command uses a fixed argument vector and never a shell.
        """
        if self._root_fd < 0:
            return None
        fd_path = f"/proc/self/fd/{self._root_fd}"
        if not os.path.exists(fd_path):
            fd_path = f"/dev/fd/{self._root_fd}"
        if not os.path.exists(fd_path):
            return None
        try:
            result = subprocess.run(
                ["git", "-C", fd_path, "symbolic-ref", "--quiet", "--short", "HEAD"],
                check=True,
                capture_output=True,
                text=True,
                timeout=2,
                pass_fds=(self._root_fd,),
            )
        except (OSError, subprocess.SubprocessError):
            return None
        branch = result.stdout.strip()
        return branch or None

    def close(self) -> None:
        if self._root_fd >= 0:
            os.close(self._root_fd)
            self._root_fd = -1

    def __enter__(self) -> "WorkspaceAdapter":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    @staticmethod
    def _parts(value: Any) -> tuple[str, ...]:
        if not isinstance(value, str) or not value or "\x00" in value or "\\" in value:
            raise WorkspaceSecurityError("workspace path is invalid")
        if value.startswith("/") or (len(value) >= 2 and value[1] == ":"):
            raise WorkspaceSecurityError("absolute workspace paths are forbidden")
        parts = tuple(value.split("/"))
        if any(part in {"", ".", ".."} for part in parts):
            raise WorkspaceSecurityError("workspace path is not canonical")
        return parts

    def _parent(self, parts: tuple[str, ...]) -> tuple[int, str]:
        current = os.dup(self._root_fd)
        try:
            for part in parts[:-1]:
                next_fd = os.open(
                    part,
                    os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                    dir_fd=current,
                )
                os.close(current)
                current = next_fd
            return current, parts[-1]
        except Exception:
            os.close(current)
            raise

    @staticmethod
    def _path_arg(arguments: dict[str, Any]) -> str:
        supplied = [arguments[key] for key in ("path", "file_path") if key in arguments]
        if len(supplied) != 1 or not isinstance(supplied[0], str):
            raise WorkspaceSecurityError("exactly one path string is required")
        return supplied[0]

    async def execute(self, request: ToolRequest) -> Any:
        if request.tool != "workspace" or request.operation not in self.OPERATIONS:
            raise WorkspaceSecurityError("unsupported workspace operation")
        parts = self._parts(self._path_arg(request.arguments))
        parent_fd, name = self._parent(parts)
        try:
            if request.operation == "list_directory":
                directory_fd = os.open(
                    name,
                    os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                    dir_fd=parent_fd,
                )
                try:
                    return sorted(os.listdir(directory_fd))
                finally:
                    os.close(directory_fd)

            if request.operation == "delete_file":
                info = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise WorkspaceSecurityError("only regular files can be deleted")
                os.unlink(name, dir_fd=parent_fd)
                return {"deleted": True}

            if request.operation == "read_file":
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent_fd)
                try:
                    info = os.fstat(fd)
                    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > self.MAX_FILE_BYTES:
                        raise WorkspaceSecurityError("file type or size is not permitted")
                    with os.fdopen(fd, "rb", closefd=False) as stream:
                        data = stream.read(self.MAX_FILE_BYTES + 1)
                    if len(data) > self.MAX_FILE_BYTES:
                        raise WorkspaceSecurityError("file exceeds workspace size limit")
                    return data.decode("utf-8")
                finally:
                    os.close(fd)

            content = request.arguments.get("content")
            if not isinstance(content, str):
                raise WorkspaceSecurityError("write operation requires UTF-8 text content")
            encoded = content.encode("utf-8")
            if len(encoded) > self.MAX_FILE_BYTES:
                raise WorkspaceSecurityError("content exceeds workspace size limit")

            # Never truncate before inspecting the opened inode: O_TRUNC here
            # would modify every external hard link before nlink is checked.
            flags = os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            if request.operation == "create_file":
                flags |= os.O_CREAT | os.O_EXCL
            elif request.operation == "write_file":
                flags |= os.O_CREAT
            fd = os.open(name, flags, 0o600, dir_fd=parent_fd)
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise WorkspaceSecurityError("only unlinked regular files can be written")
                os.ftruncate(fd, 0)
                view = memoryview(encoded)
                while view:
                    written = os.write(fd, view)
                    if written <= 0:
                        raise OSError("short workspace write")
                    view = view[written:]
            finally:
                os.close(fd)
            return {"written_bytes": len(encoded)}
        finally:
            os.close(parent_fd)
