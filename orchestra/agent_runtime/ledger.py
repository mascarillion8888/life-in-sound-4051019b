"""Crash-tolerant append-only JSONL event ledger with atomic snapshots."""

from __future__ import annotations

import json
import os
import tempfile
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .redaction import redact


class LedgerCorruptionError(RuntimeError):
    """Raised when a complete ledger record cannot be decoded."""


class RunLedger:
    MAX_EVENT_BYTES = 1_000_000

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.snapshot_path = self.path.with_suffix(self.path.suffix + ".snapshot")
        self.lock_path = self.path.with_suffix(self.path.suffix + ".lock")
        self._lock = threading.RLock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.touch(exist_ok=True)
        self.lock_path.touch(exist_ok=True)
        if self.lock_path.stat().st_size == 0:
            self.lock_path.write_bytes(b"\0")

    @contextmanager
    def _process_lock(self):
        """Serialize ledger operations across supervisor processes."""
        fd = os.open(self.lock_path, os.O_RDWR)
        locked = False
        try:
            if os.name == "nt":
                import msvcrt

                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
            else:
                import fcntl

                fcntl.flock(fd, fcntl.LOCK_EX)
            locked = True
            yield
        finally:
            if locked:
                if os.name == "nt":
                    import msvcrt

                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    @staticmethod
    def _timestamp() -> str:
        return datetime.now(timezone.utc).isoformat()

    def append(self, event_type: str, task_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        if not event_type.strip() or not task_id.strip():
            raise ValueError("event type and task id must be non-empty")
        event = {
            "event_id": str(uuid.uuid4()),
            "timestamp": self._timestamp(),
            "event_type": event_type,
            "task_id": task_id,
            "payload": redact(payload),
        }
        line = (json.dumps(event, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n").encode("utf-8")
        if len(line) > self.MAX_EVENT_BYTES:
            raise ValueError("ledger event exceeds maximum size")
        with self._lock, self._process_lock():
            fd = os.open(self.path, os.O_WRONLY | os.O_APPEND)
            try:
                written = os.write(fd, line)
                if written != len(line):
                    raise OSError("short write while appending ledger event")
                os.fsync(fd)
            finally:
                os.close(fd)
        return event

    def read_events(self, *, repair_incomplete_tail: bool = True) -> list[dict[str, Any]]:
        with self._lock, self._process_lock():
            raw = self.path.read_bytes()
            if raw and not raw.endswith(b"\n"):
                if not repair_incomplete_tail:
                    raise LedgerCorruptionError("ledger ends with an incomplete record")
                last_newline = raw.rfind(b"\n")
                valid_end = last_newline + 1
                with self.path.open("r+b") as stream:
                    stream.truncate(valid_end)
                    stream.flush()
                    os.fsync(stream.fileno())
                raw = raw[:valid_end]

        events: list[dict[str, Any]] = []
        for index, line in enumerate(raw.splitlines(), start=1):
            if not line:
                continue
            try:
                event = json.loads(line)
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise LedgerCorruptionError(f"invalid complete ledger record at line {index}") from exc
            if not isinstance(event, dict) or not {"event_id", "event_type", "task_id", "payload"}.issubset(event):
                raise LedgerCorruptionError(f"invalid ledger event shape at line {index}")
            events.append(event)
        return events

    def write_snapshot(self, data: dict[str, Any]) -> None:
        safe_data = redact(data)
        encoded = (json.dumps(safe_data, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")
        with self._lock, self._process_lock():
            fd, temporary = tempfile.mkstemp(prefix=f".{self.snapshot_path.name}.", dir=self.snapshot_path.parent)
            try:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(encoded)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, self.snapshot_path)
                if hasattr(os, "O_DIRECTORY"):
                    dir_fd = os.open(self.snapshot_path.parent, os.O_RDONLY | os.O_DIRECTORY)
                    try:
                        os.fsync(dir_fd)
                    finally:
                        os.close(dir_fd)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)

    def load_snapshot(self) -> dict[str, Any] | None:
        with self._lock:
            if not self.snapshot_path.exists():
                return None
            try:
                data = json.loads(self.snapshot_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise LedgerCorruptionError("snapshot cannot be decoded") from exc
            if not isinstance(data, dict):
                raise LedgerCorruptionError("snapshot must contain a JSON object")
            return data
