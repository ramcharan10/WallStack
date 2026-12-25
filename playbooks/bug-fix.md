# Playbook: Bug Fix

- **Default Tier:** Tier 1 (escalate to Tier 2 if root cause spans architecture/schema)

## Steps
1. **Locate & Trace (`explorer` if unfamiliar):** Map exact entry point, failing state, and callers with `file:line` references.
2. **Reproduce First (Red):** Write a minimal failing test or deterministic repro command. Confirm it fails for the exact reported reason *before* changing production code.
3. **Root-Cause Fix (Green):** Patch the actual cause with the smallest possible diff—never mask symptoms with silent `try/catch` or null-coercing band-aids.
4. **Revisit the hypothesis:** If two attempted fixes sharing the same hypothesis fail, **STOP**. Write down the assumed premise and test that premise directly (log, inspect state, isolate dependency) before editing again.
5. **Deslop (`$deslop`):** Strip debug logs, speculative checks, and unrelated churn from `git diff`.
6. **Fresh Verification:** Re-run the new regression test AND full affected test suite. Report exact command output.
7. **Promote (`$compound`):** Ask if this bug class can be prevented permanently at Level 1 (lint/type/hook) or Level 2 (already covered by regression test).
