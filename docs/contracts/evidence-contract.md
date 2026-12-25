# Completion evidence

Reproduce the original failure. Run the same check after the change and include the affected regression suite. Record the command, exit status, relevant result, and any remaining uncertainty.

| Surface | Additional checks |
| --- | --- |
| CLI | Invoke the installed binary with valid and invalid arguments. Check output and exit codes. |
| Hook | Verify a permitted and a denied operation with the target client. Inspect the resulting files. |
| API | Check responses and persisted state for valid, invalid and unauthorized inputs. |
| UI | Use the running app. Inspect the rendered result, console and interaction states. |
| Migration | Test the transition on representative data. Exercise rollback or idempotence. |
| Optimization | Use the same environment and inputs. Report repeated measurements and correctness checks. |

Run `wallstack verify` after the last edit. A missing check, inconclusive search or stale record leaves the corresponding claim unverified. Report those gaps.
