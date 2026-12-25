import path from 'node:path';
import { formatBenchMarkdown, runBench, scaffoldSuiteFromGitHistory } from '../lib/bench.mjs';
import { blindReview, summarizePilot } from '../lib/scorecard.mjs';
import { readJsonSafe, writeJson } from '../lib/paths.mjs';

function output(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

export function benchCommand(positional, flags) {
  if (flags['from-pr'] !== undefined) {
    const count = flags['from-pr'] === true ? 5 : Number(flags['from-pr']);
    if (!Number.isInteger(count) || count <= 0) throw new Error('Expected a positive --from-pr count');
    const { suitePath, suite } = scaffoldSuiteFromGitHistory({
      cwd:positional[0] || process.cwd(), count, out:flags.out
    });
    if (flags.json) output({suitePath,suite});
    else console.log('Scaffolded historical evaluation suite ('+suite.tasks.length+' task(s)) -> '+suitePath);
    return 0;
  }
  if (flags.score) {
    const prior = readJsonSafe(path.resolve(flags.score));
    if (!prior?.pilot || prior.dryRun || prior.validateOnly || !Array.isArray(prior.results)) {
      throw new Error('Expected a completed pilot results JSON file');
    }
    const feedback = flags.reviews ? readJsonSafe(path.resolve(flags.reviews)) : [];
    const packet = blindReview(prior);
    const valid = r => {
      if (!r || !Number.isFinite(r.minutes) || r.minutes < 0) return false;
      if (Boolean(r.patchDigest) === Boolean(r.blockDigest)) return false;
      return r.blockDigest
        ? typeof r.legal === 'boolean' && packet.some(item=>item.blockDigest === r.blockDigest)
        : typeof r.pass === 'boolean' && packet.some(item=>item.patchDigest === r.patchDigest);
    };
    if (!Array.isArray(feedback) || !feedback.every(valid)) {
      throw new Error('Each review needs minutes and a known patchDigest with pass, or blockDigest with legal');
    }
    const score = summarizePilot(prior,feedback);
    if (flags['review-packet']) writeJson(flags['review-packet'],packet);
    if (flags.out) writeJson(flags.out,score);
    output(score);
    return 0;
  }
  const report = runBench(positional[0], {
    compareSkill:flags['compare-skill'], pilot:Boolean(flags.pilot), validateOnly:Boolean(flags['validate-only']),
    dryRun:Boolean(flags['dry-run']), out:flags.out, artifacts:flags.artifacts
  });
  if (report.pilot && !report.validateOnly && !report.dryRun) {
    report.scorecard = summarizePilot(report);
    writeJson(report.outPath,report);
    if (flags['review-packet']) writeJson(flags['review-packet'],blindReview(report));
  }
  if (flags.json) output(report);
  else {
    process.stdout.write(formatBenchMarkdown(report));
    if (report.scorecard) output(report.scorecard);
    if (report.outPath) console.log('Report saved to '+report.outPath);
  }
  return /^(REJECT|INVALID|MISSING|CLI_VERSION_MISMATCH|PRUNE|INCONCLUSIVE)/.test(report.verdict) ||
    report.results.some(r => r.order.some(arm=>r[arm]?.infrastructureError)) ? 1 : 0;
}
