# Agent Runtime Core (A1/A2)

Provider-independent primitives for the development-only autonomous agent.
This package is not imported by `src/` and does not execute model or external
provider calls.

A1 provides task models, deterministic state transitions, persistent supervisor,
append-only JSONL run ledger, crash-tail recovery, atomic snapshots and secret
redaction.

A2 adds a default-deny tool policy and adapter registry. Reads and feature-branch
writes are the only default capabilities. Production, secret, destructive,
preview-write and spending actions require explicit policy configuration.
Positive spending limits require a persistent ledger and budget reservations
survive process restart. Dry-run never invokes an adapter or charges budget.

Run tests from the repository root:

```bash
python -m unittest discover -s orchestra/tests -v
python -m compileall -q orchestra/agent_runtime orchestra/tests
```

The JSONL run ledger is append-only. An incomplete final record is truncated
on recovery; a malformed complete record fails closed. Snapshots are derived
and atomically replaced. Secrets are redacted before serialization.
