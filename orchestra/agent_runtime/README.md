# Agent Runtime Core (A1–A6)

Provider-independent primitives for the development-only autonomous agent.
This package is not imported by `src/` and does not execute model or external
provider calls.

- **A1:** typed task model, deterministic state transitions, persistent
  supervisor, append-only JSONL ledger, crash-tail recovery, atomic snapshots
  and secret redaction. Supervisor recovery skips known tool/role/repair/queue/
  lesson events while preserving task state.
- **A2a:** default-deny tool policy, operation/capability registry, branch-only
  writes, exact Production/secret/destructive grants, network host allowlist,
  dry-run and persistent spending-budget reservations. Every branch-write capability
  additionally requires a trusted `EXECUTING` task state and a real Git branch
  identity read through the pinned workspace root descriptor (not its replaceable
  pathname); absent/detached/mismatched checkout identity or resolver failures
  are denied before the tool adapter is invoked. Repository file/branch operations require `BRANCH_WRITE` specifically; they cannot
  be relabeled as Preview writes. Preview, Production, secret-write, destructive
  and spending capabilities also require a trusted `EXECUTING` task.
- **A3:** four distinct canonical roles (Architecture, Coding, Review, Testing).
  Review and Testing must explicitly approve; a blocked review prevents testing.
- **A4:** bounded self-repair. Permission, credential and quota failures block
  immediately; unchanged failed approaches cannot repeat; attempt history
  survives restart.
- **A5:** persistent dependency-aware task queue with P0/P1/P2 priority and
  blocked dependency detection.
- **A6:** append-only lesson proposals, independent reviewer/tester verification,
  restart recovery, search over verified lessons and explicit supersession.

Run tests from the repository root:

```bash
python -m unittest discover -s orchestra/tests -v
python -m compileall -q orchestra/agent_runtime orchestra/tests
```

A2b live GitHub/Vercel/Supabase adapters and a scheduled runtime remain separate
integration work. Use `ToolRegistry.for_workspace(policy, ledger, supervisor=supervisor,
workspace=workspace)` to bind trusted task/task-state resolvers and the pinned
workspace's `current_branch` method in one place. Do not pass model-supplied
state or branch values to these resolvers. No provider or production action is enabled by these core modules.
