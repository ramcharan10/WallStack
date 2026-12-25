---
name: security
description: Independent security and trust-boundary audit for OpenAI Codex. Dispatches read-only security-auditor with fork_turns="none" to audit untrusted inputs, injection sinks, authz, path traversal, secrets, and supply-chain risks with concrete exploit paths.
---

# Security — Threat Model & Diff Security Audit

Invoke `$security` before shipping changes touching authentication, authorization, shell execution, SQL/queries, file paths, webhooks, parsing untrusted inputs, hooks, or dependencies.

## Protocol

### Step 1: Map Trust Boundaries & Untrusted Sinks
Identify every surface touched in `git diff`:
- External inputs (HTTP params/headers/body, CLI args, env vars, `stdin`, webhooks, file uploads, LLM outputs)
- Dangerous sinks (`exec`/`execSync`/shell strings, SQL queries, HTML/template rendering, `path.resolve`/filesystem writes, `eval`/dynamic imports, outbound URL fetches)
- AuthN / AuthZ checks, token handling, cryptography, and secret storage/logging

### Step 2: Dispatch Independent `security-auditor` (`fork_turns: "none"`)
Spawn `.codex/agents/security-auditor.toml` using **`spawn_agent { fork_turns: "none" }`** with the branch diff and boundary list. Audit specifically for:
1. **Command & Argument Injection:** Unsanitized interpolation into shells (`execSync` vs `execFileSync`/`spawnSync` argv arrays).
2. **Path Traversal & Symlink Escape:** Missing canonicalization (`realpathSync` / boundary prefix checks) on user-supplied paths.
3. **AuthN / AuthZ & IDOR:** Missing ownership checks, privilege escalation, default-open fallbacks.
4. **SQL / NoSQL / Template / XSS / SSRF:** String concatenation into queries, unvalidated outbound URLs (metadata IPs `169.254.169.254`, localhost bypasses).
5. **Secret Exposure:** Hardcoded tokens, leaking `.env` or headers into logs/errors/prompts.
6. **Hook & Supply-Chain Integrity:** Untrusted shell commands, `curl|sh`, unpinned/unvetted scripts.

### Step 3: Enforce Verdict & Add Regression Tests
- Output explicit **`PASS`** or **`BLOCK`** verdict with findings ranked `CRITICAL` / `HIGH` / `MEDIUM` / `LOW`.
- Every finding MUST include `file:line`, concrete `Attack Path`, and `Minimal Remediation`.
- Fix all `CRITICAL` and `HIGH` findings, add an automated negative security test proving the exploit path is blocked, and re-run `wallstack verify`.

## Anti-Rationalization Table

| Temptation | Required Discipline |
| :--- | :--- |
| "This input only comes from internal users/tools." | Internal boundaries fail constantly; validate at the boundary with safe APIs (`execFileSync`, parameterized queries). |
| "Let me list 20 generic OWASP tips without checking the diff." | Noise hides real bugs; report only concrete exploitable paths present in actual code. |
| "Tests pass so the fix is safe." | Functional tests rarely test malicious inputs; add explicit adversarial test cases. |
