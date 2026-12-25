---
name: qa
description: Hands-and-eyes runtime, CLI, API, and browser verification for OpenAI Codex. Proves the change actually works end-to-end against real execution surfaces and produces a concrete Verification Evidence block.
---

# QA — Hands-and-Eyes Runtime Verification

Compile success and unit tests are necessary—not sufficient. Invoke `$qa` to prove the real application, CLI, API, or UI works end-to-end before shipping (`docs/contracts/evidence-contract.md`).

## Verification Matrix by Surface

| Surface | Mandatory Live Proof |
| :--- | :--- |
| **CLI / Scripts** | Execute real binary/command across happy path, invalid args, error exit codes, and edge inputs |
| **Backend / API** | Hit real endpoints/handlers with valid, malformed, unauthorized, and boundary payloads; verify status codes, response shapes, and persisted state |
| **Frontend / UI** | Launch real app/dev server; inspect rendered layout, console errors, network failures, keyboard focus, loading/empty/error states, and mobile/narrow viewport |
| **Database / Migrations** | Run migration up, inspect schema/constraints, verify idempotency/rollback against a local test DB |
| **Codex Hooks / Plugin** | Pipe realistic Codex JSON `stdin` payloads covering both allow (`exit 0`) and deny (`exit 2` / `permissionDecision: "deny"`) cases |

## Execution Protocol

1. **Test Against Real State:** Prefer temp directories, local test servers, or real browser sessions over mocked stubs.
2. **Test the Unhappy Paths Explicitly:** Empty inputs, missing files, permission errors, malformed JSON, boundary values, concurrent/repeated runs.
3. **Zero Silent Failures:** Inspect `stderr`, browser console logs, HTTP 4xx/5xx responses, and non-zero exit codes—treat unexpected warnings as findings.
4. **Fix & Re-Verify Fresh:** If `$qa` catches a defect, turn it into an automated test (`$tdd`), fix minimally, and re-run `$qa` *after* the final edit.
5. **Stamp Evidence:** Run `wallstack verify` (with `--tasks` if under a delta) so `.wallstack/.last-verified` matches the final working tree fingerprint.

## Evidence for a critical claim
Report the strongest evidence you collected and the remaining uncertainty.
1. **Assertion only** — *"It looks fine"* (worthless alone)
2. **Code pointer** — Cited exact `file:line` or dependency source
3. **Failure-path trace** — Walked step-by-step why the bad case cannot reach
4. **Executed script** — Ran a real script/test importing production code that fails loud if wrong
5. **Running app repro** — Exercised end-to-end against the live CLI/API/UI

## Project-Local Verification Skill, `wallstack browse` & Feature Maps
Use the WallStack browser commands to check a running application in Chrome.
```bash
wallstack browse start
wallstack browse goto http://127.0.0.1:3000
wallstack browse text "h1" && wallstack browse click "#submit" && wallstack browse screenshot
wallstack browse stop
```
For recurring apps, scaffold Feature Maps via `wallstack intake init-features` (`.wallstack/features/README.md` + per-feature journeys).
- **Able-to-Fail Mutation Rule:** Never trust a newly authored verification check until you confirm it catches a deliberately broken variant (removed guard, inverted condition, or bad payload) and then restore clean code.

## Required Verification Evidence Output

```markdown
### Verification Evidence
- **Proof Level Reached:** `<Level 1-5>`
- **Commands / Flows Run:** `<exact commands or live flows>`
- **Observed Results:** `<exit codes, pass/fail counts, live state observed>`
- **Edge / Error Cases Checked:** `<list>`
- **Not Verified (Explicit Gaps):** `<anything requiring unavailable external infra — never hide>`
```
