# 1. Install and verify Codex integration

Choose one [installation method](../CODEX_SETUP.md). Start with a disposable project and a small test policy. Use `wallstack doctor` for file and schema checks. In Codex, inspect `/hooks` and review each trusted command.

Try a patch adding `import '../db/store.mjs'` under `src/ui/` with the starter rules. You should see `no-ui-importing-db` and a suggested correction. Check that the file was never written. Then try a permitted service import and inspect the resulting file.

The repository's integration test runs this sequence using the real Codex CLI, a temporary home and a local scripted service. It verifies session context, handler decisions, remediation and the saved files in both project and plugin installations. It does not grant trust in your personal profile.

For automation that must write files, use `codex exec --sandbox workspace-write` in a suitable workspace. A project may impose additional restrictions. Hook approval and filesystem access are separate checks.
