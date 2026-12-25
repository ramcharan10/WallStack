---
name: deslop
description: Diff-only anti-slop, no-comments, and prose unslop pass. Strips unnecessary abstractions, single-caller wrappers, dead code, speculative fallbacks, syntax-narrating comments, and fake-green test bloat before shipping.
---

# Simplify a working change

Run `$deslop` after the behavior works and before `$ship`. Limit the review to the branch diff. Run `wallstack garden --diff` to locate skipped tests, suppressions and stale references.

For each addition, identify the requirement it serves. Remove speculative options. Reuse existing helpers or standard library functionality where it makes the code clearer. Keep the smallest readable implementation that preserves the required behavior.

## Review the diff

1. **Single-Caller Wrappers & Premature Abstractions:**
   - Inline one-off helper functions, unnecessary factory/adapter classes, and pass-through wrappers that force readers to jump files without adding clarity.
2. **Speculative Defensive Slop:**
   - Delete dead fallback branches for impossible states, silent `try { ... } catch {}` error swallowing, unused config options, and backwards-compatibility shims nobody requested.
3. **Syntax-Narrating Comments & Suppression Audit:**
   - Delete comments that restate what code literally does (`// loop over items`, `// return result`), AI changelog banners (`// Added for ticket T2`), and JSDoc duplicating TypeScript types.
   - Audit every `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, and `"do not remove / fine for now / too risky"` alibi: if it masks a real safety/correctness issue or messy owned code, delete the alibi and mark/refactor the underlying symbol (`MUST KILL`) instead of polishing the comment.
   - Keep **only** legal headers, public API contracts, external-protocol/vendor invariants, or issue/RFC links code cannot express.
4. **Fake-Green Test Bloat:**
   - Remove tautological assertions (`expect(mock).toHaveBeenCalled()` when the real unit was mocked away), duplicate test cases adding zero branch coverage, and stray console logs.
5. **Diff & Scope Hygiene:**
   - Revert accidental formatting churn, unrelated import reorders, dead imports, and leftover debug files.
6. **Prose *Unslop* (Docs, PR Body, Commit Messages):**
   - Cut filler adverbs ("seamlessly", "robustly", "comprehensive", "leverage"), redundant throat-clearing, and bloated tables; state facts directly.

## Mandatory Post-Deslop Re-Verification
Any edit made during `$deslop` invalidates prior test runs. Re-run `wallstack verify` (or the full test + lint suite) **after** the final cleanup edit before claiming readiness.

## Output Summary
Report:
- Net diff change (`+added / -removed` lines before vs. after `$deslop`)
- Concrete bullet list of every simplification with `file:line`
- Fresh post-deslop verification command & exit status
