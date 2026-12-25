import { execFileSync } from 'node:child_process';
import path from 'node:path';

export function summarizePrState(pr) {
  const checks = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  const failingChecks = [];
  const pendingChecks = [];
  const passingChecks = [];

  for (const check of checks) {
    const name = check.name || check.context || 'unnamed-check';
    const conclusion = String(check.conclusion || check.state || '').toUpperCase();
    const status = String(check.status || '').toUpperCase();

    if (
      conclusion === 'FAILURE' ||
      conclusion === 'ERROR' ||
      conclusion === 'TIMED_OUT' ||
      conclusion === 'ACTION_REQUIRED' ||
      conclusion === 'CANCELLED'
    ) {
      failingChecks.push({ name, conclusion, url: check.detailsUrl || check.targetUrl || '' });
    } else if (
      status === 'IN_PROGRESS' ||
      status === 'QUEUED' ||
      status === 'PENDING' ||
      conclusion === 'PENDING' ||
      (!conclusion && status !== 'COMPLETED')
    ) {
      pendingChecks.push({ name, status: status || conclusion || 'PENDING' });
    } else {
      passingChecks.push({ name, conclusion: conclusion || 'SUCCESS' });
    }
  }

  const reviewDecision = String(pr.reviewDecision || 'NONE').toUpperCase();
  const mergeable = String(pr.mergeable || 'UNKNOWN').toUpperCase();
  const comments = Array.isArray(pr.comments) ? pr.comments.length : 0;
  const reviews = Array.isArray(pr.reviews) ? pr.reviews : [];
  const changesRequestedReviews = reviews.filter(
    (r) => String(r.state || '').toUpperCase() === 'CHANGES_REQUESTED'
  );

  let nextAction = 'READY_TO_MERGE';
  if (mergeable === 'CONFLICTING') {
    nextAction = 'RESOLVE_CONFLICT';
  } else if (failingChecks.length > 0) {
    nextAction = 'FIX_CI';
  } else if (reviewDecision === 'CHANGES_REQUESTED' || changesRequestedReviews.length > 0) {
    nextAction = 'ADDRESS_REVIEWS';
  } else if (pendingChecks.length > 0) {
    nextAction = 'WAIT_CI';
  } else if (reviewDecision === 'REVIEW_REQUIRED') {
    nextAction = 'AWAIT_APPROVAL';
  }

  return {
    number: pr.number,
    title: pr.title,
    url: pr.url || '',
    state: pr.state || 'OPEN',
    isDraft: Boolean(pr.isDraft),
    headRefName: pr.headRefName || '',
    baseRefName: pr.baseRefName || '',
    mergeable,
    reviewDecision,
    commentsCount: comments,
    passingCount: passingChecks.length,
    pendingCount: pendingChecks.length,
    failingChecks,
    pendingChecks,
    nextAction
  };
}

export function runWatchPr(prRef, options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const fields = [
    'number',
    'title',
    'url',
    'state',
    'isDraft',
    'headRefName',
    'baseRefName',
    'mergeable',
    'reviewDecision',
    'statusCheckRollup',
    'comments',
    'reviews'
  ].join(',');

  const args = ['pr', 'view'];
  if (prRef) args.push(String(prRef));
  args.push('--json', fields);

  let stdout;
  try {
    stdout = execFileSync('gh', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    const detail = (err.stderr || err.message || '').trim();
    throw new Error(
      `Unable to inspect PR via \`gh\`: ${detail || 'ensure GitHub CLI (`gh`) is installed, authenticated, and you are on a PR branch (or pass a PR number).'}`
    );
  }

  const parsed = JSON.parse(stdout);
  return summarizePrState(parsed);
}

export function formatWatchPrReport(summary) {
  const lines = [
    `WallStack Watch-PR — #${summary.number}: ${summary.title}`,
    `  Branch:  ${summary.headRefName} -> ${summary.baseRefName} (${summary.state}${summary.isDraft ? ', DRAFT' : ''})`,
    `  URL:     ${summary.url || 'n/a'}`,
    `  Checks:  ${summary.passingCount} passing, ${summary.pendingCount} pending, ${summary.failingChecks.length} failing`,
    `  Review:  ${summary.reviewDecision} | Mergeable: ${summary.mergeable} | Comments: ${summary.commentsCount}`,
    `  Action:  ${summary.nextAction}`
  ];

  if (summary.failingChecks.length > 0) {
    lines.push('', '  Failing Checks:');
    for (const c of summary.failingChecks) {
      lines.push(`    - ${c.name} (${c.conclusion})${c.url ? ` — ${c.url}` : ''}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
