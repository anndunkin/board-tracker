// Installs the previous release, saves made-up records in it, then checks that
// upgrading, repairing and uninstalling all keep those records.
// Run by GitHub Actions on Windows only.
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PRODUCT = 'Board Tracker';
const OUTPUT = 'dist';
const MARK = 'Upgrade test';

/** True once the app has its database open. */
const READY = async () => Array.isArray(await window.boardTracker.companies.list());
const prepare = null;

async function seed(call) {
  await call(async () => {
    const api = window.boardTracker;
    const company = await api.companies.create({ name: 'Upgrade test Zoë Ltd', sector: 'Testing', website: 'https://example.com', board_size: 7, notes: 'Line one\nLine two' });
    await api.companies.addAlias(company.id, 'Upgrade Alias');
    const position = await api.positions.create({ company_id: company.id, status: 'current', position_type: 'advisory_board', start_date: '2026-01-15', notes: 'Sample position' });
    await api.compensation.create({ position_id: position.id, type: 'cash', amount: 12500.5, currency: 'USD', frequency: 'annual', notes: 'Sample pay' });
    await api.deadlines.create({ company_id: company.id, position_id: position.id, title: 'Upgrade deadline', deadline_type: 'other', due_date: '2030-06-01', notes: null });
  });
}

async function read(call) {
  return call(async () => {
    const api = window.boardTracker;
    const companies = [];
    for (const c of await api.companies.list()) companies.push(await api.companies.get(c.id));
    const deadlines = (await api.deadlines.list({ include_completed: true })).filter((d) => d.title === 'Upgrade deadline').map(({ id, title, due_date, company_name }) => ({ id, title, due_date, company_name }));
    return { companies, deadlines };
  });
}

// ── Test driver ─────────────────────────────────────────────────────────────
if (process.platform !== 'win32' || !process.env.CI) throw new Error('This test installs and removes the app. Run it only on a Windows CI runner.');

const PORT = 9333;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const current = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const compare = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

function previousRelease() {
  const releases = JSON.parse(execFileSync('gh', ['release', 'list', '--limit', '50', '--exclude-drafts', '--exclude-pre-releases', '--json', 'tagName'], { encoding: 'utf8' }));
  const older = releases.map((r) => r.tagName.replace(/^v/, '')).filter((v) => /^\d+\.\d+\.\d+$/.test(v) && compare(v, current) < 0).sort(compare);
  assert(older.length, `No release older than ${current} to upgrade from`);
  return older.at(-1);
}

function installed() {
  const script = `$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
    ConvertTo-Json -Compress -InputObject @(Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '${PRODUCT}*' } | Select-Object DisplayVersion, UninstallString)`;
  return JSON.parse(execFileSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim() || '[]');
}

/** Runs an installer silently and returns the installed app's folder. */
function install(setup, version) {
  execFileSync(setup, ['/S'], { timeout: 180000 });
  const found = installed();
  assert.equal(found.length, 1, `Expected one installed copy, found ${JSON.stringify(found)}`);
  assert.equal(found[0].DisplayVersion, version);
  const dir = path.dirname(/^"?(.+?\.exe)/i.exec(found[0].UninstallString)[1]);
  assert(fs.existsSync(path.join(dir, `${PRODUCT}.exe`)), `App not found in ${dir}`);
  return dir;
}

/** Starts the installed app, runs work(call) against its window, then stops it. */
async function withApp(dir, work) {
  const app = spawn(path.join(dir, `${PRODUCT}.exe`), ['--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], { stdio: 'ignore' });
  let socket;
  try {
    let page;
    for (let i = 0; i < 60 && !page; i++) {
      await pause(1000);
      const pages = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
      page = pages.find((p) => p.type === 'page' && !p.url.startsWith('devtools:'));
    }
    assert(page, 'The app window did not open');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to the app window')); });
    const waiting = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      const answer = waiting.get(message.id);
      waiting.delete(message.id);
      if (typeof answer === 'function') answer(message);
    };
    let id = 0;
    /** Runs fn(...args) inside the app window, where its data functions live. */
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => reject(new Error(`No answer from the app: ${fn}`)), 30000);
      waiting.set(n, ({ result, error }) => {
        clearTimeout(timer);
        if (error || result.exceptionDetails) reject(new Error(error?.message ?? result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
        else resolve(result.result.value);
      });
      socket.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true } }));
    });
    for (let i = 0; ; i++) {
      if (await call(READY).catch(() => false)) break;
      assert(i < 60, 'The app did not finish opening its data');
      await pause(1000);
    }
    return await work(call);
  } finally {
    socket?.close();
    try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already closed */ }
    await pause(3000);
  }
}

/** Everything saved earlier must still be there unchanged. New fields are allowed. */
function assertKept(before, after, where = 'data') {
  if (before === null || typeof before !== 'object') return assert.strictEqual(after, before, `Changed by the upgrade: ${where}`);
  assert(after && typeof after === 'object', `Missing after the upgrade: ${where}`);
  if (Array.isArray(before)) assert.equal(after.length, before.length, `Different number of records: ${where}`);
  for (const key of Object.keys(before)) assertKept(before[key], after[key], `${where}.${key}`);
}

// Both installers sit in one folder, because some apps install next to their installer.
const staging = path.join(process.env.RUNNER_TEMP, 'upgrade-test');
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });
const isSetup = (name) => /setup.*\.exe$/i.test(name);
const from = previousRelease();
execFileSync('gh', ['release', 'download', `v${from}`, '--pattern', '*Setup*.exe', '--dir', staging], { stdio: 'inherit' });
const oldSetup = path.join(staging, fs.readdirSync(staging).find(isSetup));
const newSetup = path.join(staging, 'current-setup.exe');
fs.copyFileSync(path.join(OUTPUT, fs.readdirSync(OUTPUT).find((n) => isSetup(n) && n.includes(current))), newSetup);
assert.equal(installed().length, 0, 'The app is already installed on this runner');

prepare?.();
let dir = install(oldSetup, from);
await withApp(dir, seed);
const before = await withApp(dir, read);
assert(JSON.stringify(before).includes(MARK), 'The test records were not saved');
console.log(`Saved test records with ${from}`);

dir = install(newSetup, current);
assertKept(before, await withApp(dir, read));
console.log(`PASS: upgrade from ${from} to ${current} kept the saved records`);

fs.rmSync(path.join(dir, `${PRODUCT}.exe`));
dir = install(newSetup, current);
assertKept(before, await withApp(dir, read));
console.log('PASS: repair restored the app and kept the saved records');

const uninstaller = fs.readdirSync(dir).find((n) => /^Uninstall.*\.exe$/i.test(n));
execFileSync(path.join(dir, uninstaller), ['/S'], { timeout: 180000 });
for (let i = 0; i < 60 && (installed().length || fs.existsSync(path.join(dir, `${PRODUCT}.exe`))); i++) await pause(1000);
assert.equal(installed().length, 0, 'The app is still listed after uninstalling');
dir = install(newSetup, current);
assertKept(before, await withApp(dir, read));
console.log('PASS: uninstalling kept the saved records, and a new install opens them');
execFileSync(path.join(dir, uninstaller), ['/S'], { timeout: 180000 });
