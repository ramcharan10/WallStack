import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe, writeJson } from './paths.mjs';

function sessionPath(cwd) {
  return path.join(path.resolve(cwd), '.wallstack', 'browser-session.json');
}

export function findChromeBinary() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const macCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ];
  for (const bin of macCandidates) {
    if (fs.existsSync(bin)) return bin;
  }
  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const out = execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out.split('\n')[0];
    } catch {
      // Not present on PATH.
    }
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function requireSession(cwd) {
  const s = readJsonSafe(sessionPath(cwd));
  if (!s?.wsUrl || !s?.port) {
    throw new Error('No active browser session. Run `wallstack browse start` first.');
  }
  return s;
}

function ensureWebSocket() {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('`wallstack browse` requires Node.js >= 22 with native globalThis.WebSocket.');
  }
}

export async function cdpCall(wsUrl, method, params = {}, timeoutMs = 15_000) {
  ensureWebSocket();
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(wsUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error(`CDP timeout on ${method} after ${timeoutMs}ms`));
    }, timeoutMs);

    function finish(err, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      if (err) reject(err);
      else resolve(value);
    }

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(String(evt.data));
        if (msg.id !== 1) return;
        if (msg.error) finish(new Error(`CDP ${method} error: ${msg.error.message || JSON.stringify(msg.error)}`));
        else finish(null, msg.result || {});
      } catch (err) {
        finish(err);
      }
    });
    ws.addEventListener('error', () => finish(new Error(`CDP WebSocket error on ${method}`)));
  });
}

export async function startBrowse({ cwd = process.cwd(), port = 0, headless = true, startupTimeoutMs = 8_000 } = {}) {
  if (!Number.isSafeInteger(startupTimeoutMs) || startupTimeoutMs <= 0) {
    throw new RangeError('startupTimeoutMs must be a positive integer');
  }
  ensureWebSocket();
  const resolvedCwd = path.resolve(cwd);
  const existing = await browseStatus({ cwd: resolvedCwd });
  if (existing.running) return existing.session;

  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    throw new Error('Chrome/Chromium binary not found. Set CHROME_BIN or install Google Chrome.');
  }

  const debugPort = port > 0 ? port : await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-chrome-'));
  const args = [
    ...(headless ? ['--headless=new'] : []),
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    'about:blank'
  ];

  const proc = spawn(chromeBin, args, { detached: true, stdio: 'ignore' });
  proc.unref();

  let wsUrl = null;
  const deadline = Date.now() + startupTimeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {
      // Waiting for Chrome to bind debug port.
    }
    await sleep(150);
  }

  if (!wsUrl) {
    await closeBrowser(proc.pid, userDataDir);
    throw new Error(`Chrome failed to expose CDP target on port ${debugPort} within ${startupTimeoutMs / 1000}s.`);
  }

  const session = {
    pid: proc.pid,
    port: debugPort,
    wsUrl,
    userDataDir,
    chromeBin,
    startedAt: new Date().toISOString()
  };
  writeJson(sessionPath(resolvedCwd), session);
  return session;
}

export async function browseStatus({ cwd = process.cwd() } = {}) {
  const s = readJsonSafe(sessionPath(cwd));
  if (!s?.port) return { running: false, session: null, version: null };
  try {
    const res = await fetch(`http://127.0.0.1:${s.port}/json/version`);
    if (!res.ok) return { running: false, session: s, version: null };
    const info = await res.json();
    return { running: true, session: s, version: info.Browser || 'Chrome' };
  } catch {
    return { running: false, session: s, version: null };
  }
}

export async function browseGoto({ cwd = process.cwd(), url, waitMs = 300 } = {}) {
  if (!url) throw new Error('Missing URL: `wallstack browse goto <url>`');
  ensureWebSocket();
  const s = requireSession(cwd);
  const consoleErrors = [];
  const exceptions = [];

  await new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(s.wsUrl);
    let nextId = 1;
    let loadDone = false;
    const pending = new Map();
    const overallTimer = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      resolve();
    }, 15_000);

    function send(method, params = {}) {
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else res(msg.result || {});
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text.slice(0, 300));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const ex = msg.params?.exceptionDetails;
        exceptions.push((ex?.exception?.description || ex?.text || 'Unhandled exception').slice(0, 300));
      } else if (msg.method === 'Page.loadEventFired' && !loadDone) {
        loadDone = true;
        setTimeout(() => {
          clearTimeout(overallTimer);
          try { ws.close(); } catch { /* ignore */ }
          resolve();
        }, waitMs);
      }
    });

    ws.addEventListener('open', async () => {
      try {
        await send('Page.enable');
        await send('Runtime.enable');
        await send('Page.navigate', { url });
      } catch (err) {
        clearTimeout(overallTimer);
        try { ws.close(); } catch { /* ignore */ }
        reject(err);
      }
    });

    ws.addEventListener('error', () => {
      clearTimeout(overallTimer);
      reject(new Error('CDP WebSocket error during navigation'));
    });
  });

  const meta = await browseEvaluate({
    cwd,
    expression: 'JSON.stringify({ url: location.href, title: document.title })'
  });
  const parsed = typeof meta === 'string' ? JSON.parse(meta) : { url, title: '' };
  return { url: parsed.url, title: parsed.title, consoleErrors, exceptions };
}

export async function browseEvaluate({ cwd = process.cwd(), expression } = {}) {
  if (!expression) throw new Error('Missing JS expression.');
  const s = requireSession(cwd);
  const res = await cdpCall(s.wsUrl, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime error');
  }
  return res.result?.value;
}

export async function browseText({ cwd = process.cwd(), selector = 'body' } = {}) {
  const expr = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Selector not found: " + ${JSON.stringify(selector)});
    return (el.innerText || el.textContent || "").trim();
  })()`;
  const text = await browseEvaluate({ cwd, expression: expr });
  return { selector, text: String(text ?? '') };
}

export async function browseClick({ cwd = process.cwd(), selector } = {}) {
  if (!selector) throw new Error('Missing selector: `wallstack browse click <selector>`');
  const expr = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Selector not found: " + ${JSON.stringify(selector)});
    el.click();
    return JSON.stringify({ clicked: true, tag: el.tagName.toLowerCase(), text: (el.innerText || "").trim().slice(0, 80) });
  })()`;
  const raw = await browseEvaluate({ cwd, expression: expr });
  return typeof raw === 'string' ? JSON.parse(raw) : { clicked: true };
}

export async function browseScreenshot({ cwd = process.cwd(), out } = {}) {
  const s = requireSession(cwd);
  const outPath = path.resolve(cwd, out || path.join('.wallstack', 'qa-screenshot.png'));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const res = await cdpCall(s.wsUrl, 'Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(res.data || '', 'base64');
  fs.writeFileSync(outPath, buf);
  return { path: outPath, bytes: buf.length };
}

function signalBrowser(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (err) {
    if (err.code === 'ESRCH') return false;
    throw err;
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (signalBrowser(pid, 0)) {
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
  return true;
}

async function closeBrowser(pid, userDataDir) {
  // Only remove a direct child created by mkdtemp in this user's temp directory.
  if (typeof userDataDir !== 'string' || path.dirname(userDataDir) !== os.tmpdir() ||
      !/^wallstack-chrome-[a-zA-Z0-9]{6}$/.test(path.basename(userDataDir))) {
    throw new Error('Invalid temporary browser profile path');
  }
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('Invalid browser process ID');
  if (signalBrowser(pid, 'SIGTERM') && !await waitForExit(pid, 2000)) {
    if (signalBrowser(pid, 'SIGKILL') && !await waitForExit(pid, 1500)) {
      throw new Error('Chrome has not exited. Retry `wallstack browse stop`.');
    }
  }
  // Helper processes can finish writing after the main browser exits.
  await fs.promises.rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export async function stopBrowse({ cwd = process.cwd() } = {}) {
  const file = sessionPath(cwd);
  const s = readJsonSafe(file);
  if (!s) return { stopped: false };
  await closeBrowser(s.pid, s.userDataDir);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  return { stopped: true, pid: s.pid };
}
