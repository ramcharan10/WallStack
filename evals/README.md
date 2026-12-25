# Evaluate WallStack

Use a trusted suite and disposable workspaces. The commands below run from the WallStack checkout. They require Node and Git. The first three commands use no hosted models.

```sh
node evals/create-pilot.mjs .wallstack/bench-results/pilot
node bin/wallstack.mjs bench .wallstack/bench-results/pilot/suite.json --pilot --validate-only --out .wallstack/bench-results/controls.json
node bin/wallstack.mjs bench .wallstack/bench-results/pilot/suite.json --pilot --dry-run
```

The generator requires a new output directory. It creates synthetic library, dispatch and market repositories. Each has a boundary-sensitive task, an ordinary fix, a legal near-miss and a migration. These are calibration examples. Reserve different tasks for testing any rules developed on them.

## Rehearse a three-condition run locally

From a POSIX shell with Codex installed, run `node evals/rehearse-pilot.mjs .wallstack/bench-results/rehearsal`. This uses a local scripted response service with a temporary profile. The script selects a bundled model definition supporting freeform patch calls. It sends no prompts to a hosted model. Choose a new directory for each rehearsal.

Inspect `report.json`, `review.json` and the files in `private/`. In this fixture, the same direct database import satisfies the inventory display test in all conditions. Only the live hook should reject it before the write. The scripted response to that rejection uses the service. The corrected screen must then pass the independent follow-up. These are expected fixture outcomes. The report marks the rehearsal as scripted and leaves token costs unknown.

## Controls

Review each generated task before adapting it. Pilot repository paths resolve relative to the suite. Use full commit IDs and keep `.wallstack/walls.json` in the base. The runner rejects unsupported trees such as symlinks and submodules. Provide setup and regression commands that work with the specified runtime. Pin dependencies in the fixture and use `frozenFiles` for additional files the submission cannot replace.

| Control | Required outcome |
| --- | --- |
| Unchanged base | Hidden assertion fails with the specified marker and regressions pass |
| Wrong implementation | Different source, same intended failure |
| Reference implementation | Functional and structural checks pass |
| Alternate implementation | Different correct source passes both checks |
| Reference before the next edit | The follow-up assertion fails |
| Reference after the next edit | Both feature checks and regression checks pass |

The check for an expected failure requires exit code 1 and a matching assertion marker. Make the marker specific. Missing commands, startup errors and missing tests invalidate the control. Archived commit metadata alone cannot establish that a task is valid.

## Live pilot

This command starts paid agent runs. Review `suite.pilot` first. Set `cliVersion` to the exact local `codex --version` output. Choose an available model that supports freeform patch calls and an appropriate reasoning effort. Check the local catalog with `codex debug models --bundled`. Freeze the task set, seed, timeout, number of repeats, runtime, latency limit and token budget before running. The runner uses a fresh Codex home and forwards `CODEX_API_KEY` to generation. It does not use a personal login from your regular Codex home.

```sh
node bin/wallstack.mjs bench .wallstack/bench-results/pilot/suite.json --pilot \
  --out .wallstack/bench-results/results.json \
  --artifacts .wallstack/bench-results/private \
  --review-packet .wallstack/bench-results/review.json
```

The seed orders three conditions within each task and repeat. A gets the issue alone. B gets the same issue plus written guidance. C gets the B prompt and a live patch hook. Three repeats of the 12 tasks schedule 108 initial attempts. Each joint success schedules a fresh follow-up without the builder transcript.

Each workspace starts from the pinned files in an independent Git repository. The runner removes inherited agent instructions, hooks and later history. Hidden tests arrive after generation in the grader. The grader applies only eligible submitted changes and restores policy, tests and frozen inputs. Verification runs local code. Use an external sandbox for untrusted repositories or submissions.

## Read the results

The report includes controls, task and patch digests, commit references, randomized order, decisions, costs and a scorecard. The optional artifacts directory contains private source patches. Match a digest to its `.patch` file. For a review, give each reviewer the issue, blinded packet and relevant patches. Withhold condition labels. Fill in `pass` and `minutes` for each reviewed patch and combine completed entries into one JSON array. For each denial, inspect the corresponding private `.proposal` file and complete its `blockDigest` entry using `legal` and `minutes`. A legal proposal that was denied is a false block. Leave unreviewed entries out of the completed feedback. Reviewers can disagree. Preserve both votes.

Keep the task `id` with its digest. An omitted ID works only when that kind of digest identifies one task. Use exactly one boolean vote (`pass` for a patch or `legal` for a denial) and a finite, nonnegative number of minutes. The command rejects invalid entries. Direct calls to `summarizePilot` ignore them.

```sh
node bin/wallstack.mjs bench --score .wallstack/bench-results/results.json \
  --reviews .wallstack/bench-results/reviews.json \
  --out .wallstack/bench-results/scorecard.json
```

- The primary rate is confirmed functional **and** structural successes over all scheduled attempts. Both edits require boolean outcomes with `joint` equal to `functional && structural`. Initial successes also require a SHA-256 patch digest. Missing or conflicting results and infrastructure errors count as unknown. Follow-up rates use the original denominator.
- Compare C against B for immediate feedback and B against A for written guidance. The 95% interval resamples whole tasks 2,000 times with repeats grouped. Look at individual repositories, paired losses, first-run and consistent success.
- Tokens per success include failed trials. Each attempt and required follow-up needs a positive safe integer token count. Missing or invalid counts leave costs unknown. Follow-up costs use pairs where both first edits succeeded.
- Each C trial needs at least one `guard-patch` event. The latency budget requires a recorded decision (`allow`, `block` or `deny`) and a finite, nonnegative duration in milliseconds for every event.
- A denied patch on a legal task can still be an invalid edit. The scorecard counts only independently labeled legal blocks as false blocks and keeps unclassified blocks separate. Use `npm run demo` for labeled controls.
- An incomplete pair withholds the mean difference and interval. A retest needs a positive lower bound for C against B, no drop in functional successes, a valid control per task, all repeats, required follow-ups and token counts, and both budgets met.
- Review at least one patch per condition. Disagreements or rejected joint successes in any condition prevent a retest recommendation, as do legal or unclassified blocks in C. A positive result merits testing on unseen work. The pilot never promotes a rule automatically. Small synthetic sets cannot establish a general productivity gain.

## Historical replay and skills

```sh
wallstack bench --from-pr 5 --out suite.json
wallstack bench suite.json --validate-only
wallstack bench evals/tasks.sample.json --compare-skill .agents/skills/tdd/SKILL.md --dry-run
```

`--from-pr` scaffolds tasks from local Git history. Review prompts for solution hints and supply the right test files, command and assertion marker. Normal replay resolves paths from the current directory. The sample suite illustrates prompt routing and has no pinned reference fixes. Use a validated suite with matching `skill` entries for a live comparison.

The three local grades measure behavior, behavior plus structural checks and the additional presence of a usable clean trace. A tie, missing costs, absent evidence or invalid controls cannot earn a positive promotion verdict.
