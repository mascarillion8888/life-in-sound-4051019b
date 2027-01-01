# Agent Runtime Core (A1)

Provider-independent primitives for the development-only autonomous agent.
This package is not imported by `src/` and does not execute model or external
provider calls.

Run tests from the repository root:

```bash
python -m unittest discover -s orchestra/tests -v
```

The JSONL run ledger is append-only. An incomplete final record is truncated
on recovery; a malformed complete record fails closed. Snapshots are derived
and atomically replaced. Secrets are redacted before serialization.
