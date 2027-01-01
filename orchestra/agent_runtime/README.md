# Agent Runtime Core (A1–A4)

Provider-independent primitives for the development-only autonomous agent.
This package is not imported by `src/` and does not execute model or external
provider calls.

- **A1:** typed task model, deterministic state transitions, persistent
  supervisor, append-only JSONL run ledger, crash-tail recovery, atomic
  snapshots and secret redaction.
- **A2a:** default-deny tool policy, operation/capability registry, branch-only
  writes, exact Production/secret/destructive grants, network host allowlist,
  dry-run and persistent spending-budget reservations.
- **A3:** four distinct canonical roles (Architecture, Coding, Review, Testing).
  Review and Testing must explicitly approve; a blocked review prevents testing.
- **A4:** bounded self-repair decisions. Permission, credential and quota
  failures block immediately; unchanged failed approaches cannot repeat; attempt
  history survives restart.

Run tests from the repository root:

```bash
python -m unittest discover -s orchestra/tests -v
python -m compileall -q orchestra/agent_runtime orchestra/tests
```

A2b live GitHub/Vercel/Supabase adapters, A5 task scheduler and A6 verified
lesson store remain separate work. No provider or production action is enabled
by these core modules.
