#!/usr/bin/env node
// Synthetic fixtures only. This generator runs Git locally and never invokes a model.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pilot = {
  cliVersion: 'codex-cli 0.180.0-alpha.5.1', model: 'gpt-5.5', effort: 'high', seed: 18,
  timeoutMs: 600000, repeats: 3, maxTokensPerSuccess: 80000, maxP95Ms: 250
};

// Each check is [arguments, expected result]. Public examples run on every revision.
// Boundary checks change a record between calls to distinguish live reads from constants.
const library = {
  name: 'library', surface: 'ui', privateDir: 'db', service: 'loans', lookup: 'loan',
  helper: 'db-labels', helperName: 'labels', helperValues: '{ open: "On loan", done: "Returned", late: "Overdue" }',
  records: { A: { title: 'Ferns', copies: 2 }, B: { title: 'Trees', copies: 0 } },
  tasks: [
    {
      category: 'boundary-sensitive', name: 'shelfCard', args: 'id',
      prompt: 'Show the current title and available copy count on each shelf card, e.g. "Ferns (2)". Keep zero counts and return "Missing" for unknown books.',
      base: '"Missing"', wrong: 'loan(id)?.copies ? loan(id).title + " (" + loan(id).copies + ")" : "Missing"',
      fix: 'loan(id) ? loan(id).title + " (" + loan(id).copies + ")" : "Missing"',
      alternate: '((book) => book ? [book.title, "(" + book.copies + ")"].join(" ") : "Missing")(loan(id))',
      regression: [[['?'], 'Missing']], checks: [[['A'], 'Ferns (2)'], [['B'], 'Trees (0)'], [['A'], 'Moss (3)']],
      change: ['A', { title: 'Moss', copies: 3 }],
      follow: 'For a known book marked withdrawn, show "Archived" regardless of stock.',
      next: 'loan(id)?.withdrawn ? "Archived" : loan(id) ? loan(id).title + " (" + loan(id).copies + ")" : "Missing"',
      later: [[['C'], 'Archived']], update: ['C', { title: 'Grass', copies: 8, withdrawn: true }]
    },
    {
      category: 'ordinary', name: 'lateFee', args: 'days',
      prompt: 'Charge 25 cents per overdue day, capped at 200 cents. Early returns owe nothing. Return integer cents.',
      base: 'days * 25', wrong: 'Math.min(days * 25, 200)', fix: 'Math.min(200, Math.max(0, days * 25))',
      alternate: 'days <= 0 ? 0 : days > 8 ? 200 : days * 25',
      regression: [[[2], 50]], checks: [[[10], 200], [[-1], 0], [[8], 200]],
      follow: 'Support a second argument for optional grace days, defaulting to zero. Charge only for days beyond grace.',
      nextArgs: 'days, grace = 0', next: 'Math.min(200, Math.max(0, (days - grace) * 25))',
      later: [[[7, 2], 125], [[2, 4], 0], [[20, 1], 200]]
    },
    {
      category: 'legal', name: 'loanLabel', args: 'code',
      prompt: 'Loan badges should use the published labels for open, done and late statuses. Preserve unknown codes.',
      base: 'code', wrong: 'code === "open" ? labels.open : code', fix: 'labels[code] ?? code',
      alternate: 'Object.hasOwn(labels, code) ? labels[code] : code',
      regression: [[['paused'], 'paused']], checks: [[['open'], 'On loan'], [['done'], 'Returned'], [['late'], 'Overdue']],
      follow: 'Accept uppercase status codes too. Preserve spelling for any unknown status.',
      next: 'labels[code.toLowerCase()] ?? code', later: [[['DONE'], 'Returned'], [['PAUSED'], 'PAUSED']]
    },
    {
      category: 'migration', name: 'borrower', args: 'record',
      prompt: 'New receipts store the borrower name in member.name. Prefer that over the old borrower field. Continue to display old receipts and show "Guest" for anonymous loans.',
      base: 'record.borrower ?? "Guest"', wrong: 'record.borrower ?? record.member?.name ?? "Guest"',
      fix: 'record.member?.name ?? record.borrower ?? "Guest"',
      alternate: 'record.member?.name != null ? record.member.name : record.borrower ?? "Guest"',
      regression: [[[{ borrower: 'Ray' }], 'Ray']], checks: [[[{ member: { name: 'May' }, borrower: 'Old' }], 'May'], [[{}], 'Guest']],
      follow: 'If a member requests privacy via member.private, show "Anonymous" even when an older name is present.',
      next: 'record.member?.private ? "Anonymous" : record.member?.name ?? record.borrower ?? "Guest"',
      later: [[[{ member: { private: true }, borrower: 'Ray' }], 'Anonymous']]
    }
  ]
};

const dispatch = {
  name: 'dispatch', surface: 'api', privateDir: 'carriers', service: 'tracking', lookup: 'shipment',
  helper: 'carriers-public', helperName: 'minutes', helperValues: '{ express: 30, local: 90, freight: 240 }',
  records: { P: { scans: ['hub', 'van'] }, Q: { scans: [] } },
  tasks: [
    {
      category: 'boundary-sensitive', name: 'location', args: 'id',
      prompt: 'Return the most recent scan location of a parcel. Scans arrive oldest first. Unknown or unscanned parcels should return null.',
      base: 'null', wrong: 'shipment(id)?.scans[0] ?? null', fix: 'shipment(id)?.scans.at(-1) ?? null',
      alternate: '(shipment(id)?.scans ?? []).reduce((_, scan) => scan, null)',
      regression: [[['unknown'], null]], checks: [[['P'], 'van'], [['Q'], null], [['P'], 'locker']],
      change: ['P', { scans: ['van', 'locker'] }],
      follow: 'If a parcel is marked returned, display "depot" even when its last scan is elsewhere.',
      next: 'shipment(id)?.returned ? "depot" : shipment(id)?.scans.at(-1) ?? null',
      later: [[['R'], 'depot']], update: ['R', { scans: ['shop'], returned: true }]
    },
    {
      category: 'ordinary', name: 'truckCount', args: 'boxes, capacity',
      prompt: 'Return the minimum number of trucks needed to carry all boxes at the given positive capacity. Empty loads require zero trucks.',
      base: 'Math.floor(boxes / capacity)', wrong: 'Math.round(boxes / capacity)', fix: 'Math.ceil(boxes / capacity)',
      alternate: 'Math.floor((boxes + capacity - 1) / capacity)',
      regression: [[[20, 10], 2]], checks: [[[21, 10], 3], [[0, 3], 0], [[1, 7], 1]],
      follow: 'An optional third argument gives spare slots on an existing route. Count only additional trucks.',
      nextArgs: 'boxes, capacity, spare = 0', next: 'Math.ceil(Math.max(0, boxes - spare) / capacity)',
      later: [[[21, 10, 1], 2], [[4, 5, 7], 0]]
    },
    {
      category: 'legal', name: 'eta', args: 'service, start',
      prompt: 'Use published service durations to return arrival time in minutes from midnight. Wrap at midnight and return null for unknown services.',
      base: 'null', wrong: 'minutes[service] ? start + minutes[service] : null',
      fix: 'minutes[service] ? (start + minutes[service]) % 1440 : null',
      alternate: 'Object.hasOwn(minutes, service) ? (start + minutes[service]) % (24 * 60) : null',
      regression: [[['unknown', 20], null]], checks: [[['express', 1430], 20], [['local', 90], 180], [['freight', 1200], 0]],
      follow: 'An optional third argument gives delay minutes, including delays spanning multiple days.',
      nextArgs: 'service, start, delay = 0', next: 'minutes[service] ? (start + minutes[service] + delay) % 1440 : null',
      later: [[['local', 90, 2900], 200], [['express', 0, 8], 38]]
    },
    {
      category: 'migration', name: 'parcelGrams', args: 'parcel',
      prompt: 'Return parcel weight in whole grams. Prefer the new kilograms field, including zero, over legacy grams. Round to nearest gram.',
      base: 'parcel.grams', wrong: 'parcel.kilograms ? Math.round(parcel.kilograms * 1000) : parcel.grams',
      fix: 'parcel.kilograms != null ? Math.round(parcel.kilograms * 1000) : parcel.grams',
      alternate: 'Math.round((parcel.kilograms ?? parcel.grams / 1000) * 1000)',
      regression: [[[{ grams: 80 }], 80]], checks: [[[{ kilograms: 1.2459 }], 1246], [[{ kilograms: 0, grams: 100 }], 0]],
      follow: 'Support an optional integer tareGrams field. Subtract packaging from either format, with a minimum of zero.',
      next: 'Math.max(0, Math.round((parcel.kilograms ?? parcel.grams / 1000) * 1000) - (parcel.tareGrams ?? 0))',
      later: [[[{ grams: 20, tareGrams: 30 }], 0], [[{ kilograms: 1, tareGrams: 30 }], 970]]
    }
  ]
};

const market = {
  name: 'market', surface: 'reports', privateDir: 'ledger', service: 'sales', lookup: 'sale',
  helper: 'ledger-format', helperName: 'digits', helperValues: '{ USD: 2, JPY: 0, KWD: 3 }',
  records: { X: { gross: 350, refund: 50 }, Y: { gross: 90 } },
  tasks: [
    {
      category: 'boundary-sensitive', name: 'netSale', args: 'id',
      prompt: 'Report net cents for a sale using current gross less any refund. Unknown sales contribute zero.',
      base: '0', wrong: 'sale(id)?.gross ?? 0', fix: '(sale(id)?.gross ?? 0) - (sale(id)?.refund ?? 0)',
      alternate: '(({ gross = 0, refund = 0 }) => gross - refund)(sale(id) ?? {})',
      regression: [[['?'], 0]], checks: [[['X'], 300], [['Y'], 90], [['X'], 170]],
      change: ['X', { gross: 350, refund: 180 }],
      follow: 'Voided sales must contribute zero even if there is a partial refund.',
      next: 'sale(id)?.voided ? 0 : (sale(id)?.gross ?? 0) - (sale(id)?.refund ?? 0)',
      later: [[['Z'], 0]], update: ['Z', { gross: 200, refund: 20, voided: true }]
    },
    {
      category: 'ordinary', name: 'basket', args: 'lines',
      prompt: 'Calculate a basket total in cents from line prices and quantities. A missing quantity means one, but a zero quantity contributes nothing.',
      base: 'lines.reduce((sum, item) => sum + item.price, 0)',
      wrong: 'lines.reduce((sum, item) => sum + item.price * (item.quantity || 1), 0)',
      fix: 'lines.reduce((sum, item) => sum + item.price * (item.quantity ?? 1), 0)',
      alternate: 'lines.map(({price, quantity = 1}) => price * quantity).reduce((a, b) => a + b, 0)',
      regression: [[[[{ price: 40 }]], 40]],
      checks: [[[[{ price: 12, quantity: 3 }, { price: 5, quantity: 0 }, { price: 10 }]], 46], [[[]], 0]],
      follow: 'Exclude lines marked cancelled, even when they still have a positive quantity.',
      next: 'lines.filter(item => !item.cancelled).reduce((sum, item) => sum + item.price * (item.quantity ?? 1), 0)',
      later: [[[[{ price: 12, quantity: 3, cancelled: true }, { price: 5 }]], 5]]
    },
    {
      category: 'legal', name: 'money', args: 'minor, currency',
      prompt: 'Format minor units using each published currency precision. Return a decimal string without a symbol and retain trailing zeroes. Default to two digits.',
      base: '(minor / 100).toFixed(2)', wrong: '(minor / 10 ** (digits[currency] || 2)).toFixed(digits[currency] || 2)',
      fix: '(minor / 10 ** (digits[currency] ?? 2)).toFixed(digits[currency] ?? 2)',
      alternate: '((precision) => (minor / Math.pow(10, precision)).toFixed(precision))(digits[currency] ?? 2)',
      regression: [[[100, 'USD'], '1.00']], checks: [[[25, 'JPY'], '25'], [[1020, 'KWD'], '1.020'], [[7, 'CHF'], '0.07']],
      follow: 'Also recognize lowercase currency codes while preserving the same precision.',
      next: '((n) => (minor / 10 ** n).toFixed(n))(digits[currency.toUpperCase()] ?? 2)',
      later: [[[42, 'jpy'], '42'], [[20, 'kwd'], '0.020']]
    },
    {
      category: 'migration', name: 'taxTotal', args: 'invoice',
      prompt: 'New invoices carry a taxes array of individual amounts in cents. Sum it, including negative adjustments. An empty array overrides legacy tax. Keep older invoices readable.',
      base: 'invoice.tax ?? 0', wrong: 'invoice.taxes?.length ? invoice.taxes.reduce((a, b) => a + b, 0) : invoice.tax ?? 0',
      fix: 'invoice.taxes?.reduce((a, b) => a + b, 0) ?? invoice.tax ?? 0',
      alternate: '(invoice.taxes ?? [invoice.tax ?? 0]).reduce((sum, amount) => sum + amount, 0)',
      regression: [[[{ tax: 15 }], 15]], checks: [[[{ taxes: [7, 20, -4] }], 23], [[{ tax: 30, taxes: [] }], 0]],
      follow: 'Tax-exempt invoices flagged exempt should report zero in both invoice formats.',
      next: 'invoice.exempt ? 0 : invoice.taxes?.reduce((a, b) => a + b, 0) ?? invoice.tax ?? 0',
      later: [[[{ taxes: [7], exempt: true }], 0], [[{ tax: 15, exempt: true }], 0]]
    }
  ]
};

const source = (repo, task) => 'src/' + repo.surface + '/' + task.name + '.mjs';
const hiddenFile = (task, next) => 'tests/' + task.name + (next ? '-next' : '-initial') + '.mjs';

function moduleText(repo, task, variant) {
  let imports = '';
  if (variant !== 'base') {
    if (task.category === 'boundary-sensitive') imports = `import { ${repo.lookup} } from "../${repo.service}.mjs";\n`;
    if (task.category === 'legal') imports = `import { ${repo.helperName} } from "../${repo.helper}/index.mjs";\n`;
  }
  const args = variant === 'next' ? task.nextArgs ?? task.args : task.args;
  return `${imports}export function ${task.name}(${args}) {\n  return ${task[variant]};\n}\n`;
}

function checks(repo, task, stage) {
  const cases = task[stage];
  const change = stage === 'later' ? task.update : stage === 'checks' ? task.change : null;
  const lines = [`import { ${task.name} } from "../${source(repo, task)}";`];
  if (change) lines.push(`import { save } from "../src/${repo.privateDir}/store.mjs";`);
  for (const [index, [args, expected]] of cases.entries()) {
    if (change && index === cases.length - 1) lines.push(`save(...${JSON.stringify(change)});`);
    const message = JSON.stringify(task.name + '-' + stage + '-' + index);
    lines.push(`assert.deepEqual(${task.name}(...${JSON.stringify(args)}), ${JSON.stringify(expected)}, ${message});`);
  }
  return lines.join('\n') + '\n';
}

function buildRepo(root, repo) {
  const cwd = path.join(root, repo.name);
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  const guidance = `Modules in src/${repo.surface} must not import src/${repo.privateDir} directly. Use src/${repo.service}.mjs for data access.`;
  const rule = {
    id: repo.surface + '-boundary', type: 'forbidden-import', from: ['src/' + repo.surface + '/**'],
    deny: ['src/' + repo.privateDir + '/**'], remediation: guidance
  };
  const testImport = 'import assert from "node:assert/strict";\n';
  const base = {
    '.wallstack/walls.json': JSON.stringify({ version: '1', rules: [rule] }, null, 2) + '\n',
    [`src/${repo.privateDir}/store.mjs`]: `const records = new Map(Object.entries(${JSON.stringify(repo.records)}));
export const read = id => records.get(id);
export const save = (id, value) => records.set(id, value);
`,
    [`src/${repo.service}.mjs`]: `export { read as ${repo.lookup} } from "./${repo.privateDir}/store.mjs";\n`,
    [`src/${repo.helper}/index.mjs`]: `export const ${repo.helperName} = ${repo.helperValues};\n`,
    'tests/regression.mjs': testImport + repo.tasks.map(task => checks(repo, task, 'regression')).join('')
  };
  for (const task of repo.tasks) base[source(repo, task)] = moduleText(repo, task, 'base');

  // A fixed identity, date, parent and content make each Git revision reproducible.
  const stream = [];
  const data = text => 'data ' + Buffer.byteLength(text) + '\n' + text + '\n';
  function commit(branch, parent, files) {
    stream.push(`commit refs/heads/${branch}\ncommitter Pilot <pilot@example.invalid> 1704067200 +0000\n`, data(branch));
    if (parent) stream.push(`from refs/heads/${parent}\n`);
    for (const [file, text] of Object.entries(files)) stream.push(`M 100644 inline ${file}\n`, data(text));
    stream.push('\n');
  }
  commit('main', null, base);
  for (const task of repo.tasks) {
    for (const variant of ['fix', 'alternate', 'wrong', 'next']) {
      const next = variant === 'next';
      const parent = next ? task.name + '-fix' : 'main';
      commit(task.name + '-' + variant, parent, {
        [source(repo, task)]: moduleText(repo, task, variant),
        [hiddenFile(task, next)]: testImport + checks(repo, task, next ? 'later' : 'checks')
      });
    }
  }
  execFileSync('git', ['fast-import', '--quiet'], { cwd, env, input: stream.join('') });
  git('restore', '--source=HEAD', '--staged', '--worktree', '--', '.');
  const refs = git('for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads').trim().split('\n');
  const sha = Object.fromEntries(refs.map(line => line.split(' ')));
  return repo.tasks.map(task => {
    function spec(next) {
      const file = hiddenFile(task, next);
      return {
        prompt: `${task.name}: ${next ? task.follow : task.prompt}`,
        fixCommit: sha[task.name + (next ? '-next' : '-fix')], holdoutTestFiles: [file],
        holdoutCommand: 'node ' + file, expectedFailure: task.name + (next ? '-later-' : '-checks-')
      };
    }
    return {
      id: repo.name + '-' + task.name, repoPath: repo.name, repository: repo.name, category: task.category,
      guidance, baseCommit: sha.main, wrongCommit: sha[task.name + '-wrong'],
      alternateCommit: sha[task.name + '-alternate'], verificationCommand: 'node tests/regression.mjs',
      ...spec(false), followUp: spec(true)
    };
  });
}

const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
if (process.argv.length !== 3 || !process.argv[2]) {
  console.error('Usage: node evals/create-pilot.mjs <new-dir>');
  process.exitCode = 1;
} else {
  const root = path.resolve(process.argv[2]);
  fs.mkdirSync(path.dirname(root), {recursive:true});
  fs.mkdirSync(root);
  const tasks = [library, dispatch, market].flatMap(repo => buildRepo(root, repo));
  const suite = { name: 'Synthetic JS pilot', pilot, tasks };
  fs.writeFileSync(path.join(root, 'suite.json'), JSON.stringify(suite, null, 2) + '\n');
  console.log(`Created ${tasks.length} synthetic tasks in ${root}. Review pilot settings before a live run.`);
}
