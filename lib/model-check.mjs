import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyFileSafe, PACKAGE_ROOT, writeJson } from './paths.mjs';

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function sanitizeMermaidLabel(text) {
  return String(text || '').replace(/["\n\r<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64);
}

function buildMermaidGraph(edges, counterexample, labelFn) {
  const lines = ['stateDiagram-v2'];
  if (counterexample && counterexample.length > 0) {
    lines.push('  [*] --> S0');
    counterexample.forEach((step, idx) => {
      const fromId = `S${idx}`;
      const toId = `S${idx + 1}`;
      lines.push(`  state "${sanitizeMermaidLabel(labelFn(step.state))}" as ${fromId}`);
      lines.push(`  state "${sanitizeMermaidLabel(labelFn(step.nextState))}" as ${toId}`);
      lines.push(`  ${fromId} --> ${toId}: ${sanitizeMermaidLabel(step.action)}`);
    });
    return `${lines.join('\n')}\n`;
  }

  const nodeIds = new Map();
  let nextIdx = 0;
  function getId(key, state) {
    if (!nodeIds.has(key)) {
      const id = `S${nextIdx++}`;
      nodeIds.set(key, id);
      lines.push(`  state "${sanitizeMermaidLabel(labelFn(state))}" as ${id}`);
    }
    return nodeIds.get(key);
  }
  const capped = edges.slice(0, 80);
  if (capped.length > 0) {
    lines.push(`  [*] --> ${getId(capped[0].fromKey, capped[0].fromState)}`);
  }
  for (const edge of capped) {
    lines.push(`  ${getId(edge.fromKey, edge.fromState)} --> ${getId(edge.toKey, edge.toState)}: ${sanitizeMermaidLabel(edge.action)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function initStateMachineSpec(destInput, { cwd = process.cwd(), force = false } = {}) {
  const src = path.join(PACKAGE_ROOT, 'templates', 'state-machine.template.mjs');
  const dest = path.resolve(cwd, destInput || path.join('.wallstack', 'specs', 'state-machine.mjs'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const status = copyFileSafe(src, dest, { force });
  return { status, dest };
}

function runExternalFormalTool(specPath, ext) {
  if (ext === '.tla') {
    const jar = process.env.TLA2TOOLS_JAR;
    if (!jar || !fs.existsSync(jar)) {
      throw new Error('TLA+ model checking requires TLA2TOOLS_JAR pointing to tla2tools.jar (with `java` installed).');
    }
    const out = execFileSync('java', ['-jar', jar, specPath], { encoding: 'utf8', stdio: 'pipe' });
    return { engine: 'tlc', ok: true, output: out.slice(0, 4000) };
  }
  try {
    const out = execFileSync('lean', [specPath], { encoding: 'utf8', stdio: 'pipe' });
    return { engine: 'lean4', ok: true, output: out.slice(0, 4000) };
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error('Lean 4 verification requires `lean` installed in PATH.');
    }
    return { engine: 'lean4', ok: false, output: `${err.stdout || ''}${err.stderr || ''}`.slice(0, 4000) };
  }
}

export async function modelCheckSpec(specPathInput, options = {}) {
  if (!specPathInput) throw new Error('Missing spec path: `wallstack model-check <spec.mjs|.tla|.lean>`');
  const cwd = path.resolve(options.cwd || process.cwd());
  const specPath = path.resolve(cwd, specPathInput);
  if (!fs.existsSync(specPath)) throw new Error(`Spec file not found: ${specPath}`);

  const ext = path.extname(specPath).toLowerCase();
  if (ext === '.tla' || ext === '.lean') {
    const extRes = runExternalFormalTool(specPath, ext);
    const expectFail = Boolean(options.expectFail);
    return {
      specPath,
      name: path.basename(specPath),
      ...extRes,
      ok: expectFail ? !extRes.ok : extRes.ok,
      expectFail,
      statesExplored: 0,
      transitionsExplored: 0,
      violation: extRes.ok ? null : { kind: 'EXTERNAL_VERIFIER_FAILED', name: extRes.engine, detail: extRes.output },
      counterexample: [],
      mermaid: ''
    };
  }

  const mod = await import(`${pathToFileURL(specPath).href}?t=${Date.now()}`);
  const initialStates = Array.isArray(mod.initialStates)
    ? mod.initialStates
    : mod.initial !== undefined
      ? [mod.initial]
      : [];
  if (initialStates.length === 0 || !mod.actions || typeof mod.actions !== 'object') {
    throw new Error('State-machine spec must export `initial` (or `initialStates`) and `actions` object.');
  }

  const invariants = mod.invariants && typeof mod.invariants === 'object' ? mod.invariants : {};
  const terminalFn = typeof mod.terminal === 'function' ? mod.terminal : () => false;
  const labelFn = typeof mod.label === 'function' ? mod.label : stableStringify;
  const maxStates = Number.isInteger(options.maxStates) && options.maxStates > 0 ? options.maxStates : 5000;
  const checkDeadlock = options.checkDeadlock !== false;

  const visited = new Map();
  const queue = [];
  const edges = [];
  let transitionsExplored = 0;
  let violation = null;
  let counterexample = [];

  function reconstructPath(endKey) {
    const steps = [];
    let cur = endKey;
    while (cur) {
      const node = visited.get(cur);
      if (!node || !node.parentKey) break;
      steps.push({
        state: visited.get(node.parentKey).state,
        action: node.action,
        nextState: node.state
      });
      cur = node.parentKey;
    }
    return steps.reverse();
  }

  let truncated = false;
  for (const initState of initialStates) {
    const key = stableStringify(initState);
    if (!visited.has(key)) {
      if (visited.size >= maxStates) { truncated = true; break; }
      visited.set(key, { state: initState, parentKey: null, action: null });
      queue.push(key);
    }
  }

  while (queue.length > 0 && !violation) {
    const curKey = queue.shift();
    const curState = visited.get(curKey).state;

    for (const [invName, predicate] of Object.entries(invariants)) {
      if (typeof predicate !== 'function') continue;
      if (!predicate(curState)) {
        violation = {
          kind: 'INVARIANT_VIOLATION',
          name: invName,
          state: labelFn(curState)
        };
        counterexample = reconstructPath(curKey);
        break;
      }
    }
    if (violation) break;

    let outgoingCount = 0;
    for (const [actionName, fn] of Object.entries(mod.actions)) {
      if (typeof fn !== 'function') continue;
      const result = fn(curState);
      if (result === null || result === undefined) continue;
      const nextStates = Array.isArray(result) ? result : [result];
      for (const nextState of nextStates) {
        outgoingCount++;
        transitionsExplored++;
        const nextKey = stableStringify(nextState);
        edges.push({ fromKey: curKey, fromState: curState, toKey: nextKey, toState: nextState, action: actionName });
        if (!visited.has(nextKey)) {
          if (visited.size >= maxStates) {
            truncated = true;
            continue;
          }
          visited.set(nextKey, { state: nextState, parentKey: curKey, action: actionName });
          queue.push(nextKey);
        }
      }
    }

    if (checkDeadlock && outgoingCount === 0 && !terminalFn(curState)) {
      violation = {
        kind: 'DEADLOCK',
        name: 'NoDeadlock',
        state: labelFn(curState)
      };
      counterexample = reconstructPath(curKey);
      break;
    }
  }

  const mermaid = buildMermaidGraph(edges, counterexample, labelFn);
  const foundDefect = Boolean(violation);
  const expectFail = Boolean(options.expectFail);
  const ok = expectFail ? foundDefect : !foundDefect && !truncated;
  const verdict = truncated && !foundDefect ? 'INCONCLUSIVE' : ok ? 'PASS' : 'FAIL';

  const report = {
    specPath,
    name: mod.name || path.basename(specPath),
    engine: 'bfs',
    ok,
    verdict,
    expectFail,
    foundDefect,
    truncated,
    statesExplored: visited.size,
    transitionsExplored,
    violation,
    counterexample: counterexample.map((s) => ({
      action: s.action,
      from: labelFn(s.state),
      to: labelFn(s.nextState)
    })),
    mermaid
  };

  if (options.outDir) {
    const outDir = path.resolve(cwd, options.outDir);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'statechart.mmd'), mermaid, 'utf8');
    writeJson(path.join(outDir, 'report.json'), report);
  }

  return report;
}

export function formatModelCheckReport(report) {
  const status = report.ok
    ? report.expectFail
      ? 'PASS (mutation caught as expected)'
      : 'PASS'
    : report.verdict || 'FAIL';
  const lines = [
    `WallStack Model Check — ${status} (${report.name}, engine=${report.engine})`,
    `States Explored: ${report.statesExplored} | Transitions: ${report.transitionsExplored}${report.truncated ? ' (truncated at maxStates)' : ''}`
  ];
  if (report.violation) {
    lines.push(`Violation: [${report.violation.kind}] ${report.violation.name} at state ${report.violation.state}`);
    if (report.counterexample.length > 0) {
      lines.push('Shortest Counterexample Path:');
      report.counterexample.forEach((step, idx) => {
        lines.push(`  ${idx + 1}. ${step.from} --[${step.action}]--> ${step.to}`);
      });
    }
  }
  if (report.mermaid) {
    lines.push('', '```mermaid', report.mermaid.trim(), '```');
  }
  return `${lines.join('\n')}\n`;
}
