# Set up Android, iOS and web projects

## Your first five minutes

From the directory you want to check, try these two read-only commands. If you use npm without a global install, prefix the commands with `npx`.

```sh
wallstack platform --demo
wallstack platform
```

The first command scans three pairs of examples in memory. In the Android example a screen imports Room directly. The scanner explains why that matters, suggests a repository and shows an import that passes. Try `--demo --platform ios` or `--demo --platform web` for one example.

The second command uses your project files. Review the proposed command and any rule listed separately with a file and line. A missing runner leaves strict verification off. You can still install the rules and run `wallstack check --walls-only`. This checks structure only and writes no test pass.

In a trusted Git project, run `wallstack init`, review the generated files, review Codex hooks with `/hooks`, and run `wallstack check`. Use [the installation mode you already chose](../CODEX_SETUP.md) for subsequent setup. Tests can run project code and may require dependencies, SDKs or devices.

| Ask Codex | What to check next |
| --- | --- |
| `$wallstack android explain why this screen cannot import Room` | Follow the data from a repository into the screen. Compare the local JVM test output with the test count on a device. |
| `$wallstack ios verify this pricing change` | Test the plain Swift calculation. Use the selected simulator to check the displayed price. |
| `$wallstack web trace this client import` | Find the server lookup. Check the response fields and the actual browser interaction. |

These are three modes of one skill. Codex reads the relevant guide on demand. The preview and example results do not verify your app.

## Mixed repositories and CI

```sh
wallstack platform --json
wallstack platform --platform android
wallstack walls discover --json
wallstack check --garden --json
```

Inspect the root and conventional folders such as `android/`, `ios/`, `web/`, `mobile/`, `frontend/`, `apps/*`, `clients/*` and `packages/*`. For other layouts pass a directory to `wallstack platform` or supply a repository-level verification script.

The JSON preview includes each platform's evidence, directory, selected state, local command and guidance. `verification.command` is the combined suggestion. Each selected project must have a command or automatic setup leaves the gate off. Commands run in order and stop at the first failure. Use `init --platform web` for a deliberately focused runner. Architecture rules still cover the whole project. For a mixed CI matrix, provide a reviewed script with `init --verify-cmd "./ci/check-all"` and check the script's output for actual test counts.

Existing settings and walls are preserved on a normal reinstall. Compare proposed and installed rules before adopting changes. Update a saved runner explicitly with `--verify-cmd`. Tracked policy takes effect through the trusted review base. For copied installations, compare updated hook scripts and the WallStack skill with your local copies. Use `--force` only when replacing those files and the starter policy is intentional.

## Customize a boundary

For a project with a custom payments layer, add a rule like this to the reviewed rules array in `.wallstack/walls.json`.

```json
{
  "id": "payments-use-gateway",
  "type": "forbidden-import",
  "from": ["app/src/main/kotlin/com/example/payments/ui/**/*.kt"],
  "deny": ["com.example.payments.remote.*"],
  "message": "The payments screen imports the remote API directly.",
  "remediation": "Request the payment state from PaymentsViewModel."
}
```

Use dotted package names for Kotlin and Java and module names for Swift. On the web, `clientOnly` limits a rule to client directories, client file suffixes, directive-marked modules and any matching `clientFolders`. `deny` checks literal imports. `localDeny` adds restrictions on relative paths and familiar local prefixes such as `@/` and `~/`. Package exports, arbitrary aliases and transitive dependencies require your project's compiler or linter.

Check a legal example and an illegal one. If a rule would fail immediately, the preview reports the first location and omits the rule from the generated policy. Repair that crossing or use the [reviewed baseline procedure](../METHODOLOGY.md#adopting-a-boundary). Treat a passing command as evidence only for what it actually executed.

## Why these choices

| Evidence | Design decision |
| --- | --- |
| [Terra and Valente on dependency constraints](https://professores.dcc.ufla.br/~terra/publications_files/2009_spe.pdf) describe checking architectural dependencies against explicit restrictions. | Give each rule a stable identifier, a source scope and a forbidden dependency. Use the same check during setup, before a patch and in the final scan. |
| [Becker's controlled study of novice Java programmers](https://researchrepository.ucd.ie/rest/bitstreams/22170/retrieve) found fewer repeated errors with enhanced compiler feedback. | Pair the blocked example with a concrete repair, then run the corrected example through the scanner. |
| [Gloaguen and colleagues on repository instructions](https://arxiv.org/abs/2602.11988) found added context increased cost without consistent gains on their tasks. | Load one platform guide when relevant. Keep project instructions short and verify actual behavior. |

These studies informed the design. They did not evaluate WallStack. For local evaluation, record blocked regressions, legal edits incorrectly blocked and time to the first successful check. Compare the same tasks and fixtures across versions.

The platform examples also follow [Android's separation of UI and data access](https://developer.android.com/topic/architecture/recommendations), [Apple's scheme and destination guidance](https://developer.apple.com/library/archive/technotes/tn2339/) and [Next.js client and server module boundaries](https://nextjs.org/docs/app/getting-started/server-and-client-components).
