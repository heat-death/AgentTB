import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { copyFile, readFile, mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';
import { lexicalChild } from '../server/files.mjs';

const runCommand = promisify(execFile);
import { VERSION } from '../shared/catalog.mjs';

const archiveName = 'AgentTB-' + VERSION + '-win-x64';
if (!process.argv[2]) throw new Error('请提供待验收的包目录。');
const bytes = await readFile(resolve(process.argv[2], archiveName + '.zip'));
const work = resolve('../02-产物/23-构建与归档');
await mkdir(work, { recursive: true });
const trial = await mkdtemp(join(await realpath(work), '便携 验收-'));
for (const [relative, entry] of Object.entries(unzipSync(bytes))) {
  const file = lexicalChild(trial, relative);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, entry, { flag: 'wx' });
}
const base = join(trial, archiveName);
const library = join(base, 'Library');
const launcher = join(base, 'AgentTB.exe');
const bundled = join(base, 'runtime', 'node.exe');
const launched = spawn(launcher, ['--no-browser'], {
  cwd: base, windowsHide: true, detached: true, stdio: 'ignore',
});
await new Promise((resolve, reject) => {
  launched.once('spawn', resolve);
  launched.once('error', reject);
});
launched.unref();

async function awaitWhen(name, action, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const value = await action();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error('timeout while waiting for ' + name);
}

let request;
let state;
let desktop;
try {
  state = await awaitWhen('launcher runtime file', () => readFile(join(library, '.runtime.json'), 'utf8')
    .then(JSON.parse).catch(() => null));
  assert(Number.isInteger(state.pid) && state.pid > 0);
  const shell = join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const active = await runCommand(shell, ['-NoProfile', '-NonInteractive', '-Command',
    '$p = (Get-CimInstance Win32_Process -Filter "ProcessId = ' + state.pid + '").ExecutablePath; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))',
  ], { windowsHide: true });
  assert.equal(Buffer.from(active.stdout.trim(), 'base64').toString('utf8').toLowerCase(), bundled.toLowerCase());
  request = async (path, method = 'GET', body) => {
    const response = await fetch(state.url + '/api' + path, {
      method, signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + state.key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert(response.ok, await response.clone().text());
    return response.json();
  };
  const page = await fetch(state.url + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /AgentTB/);
  assert.equal((await request('/health')).library, library);
  let desktopThroughJunction = false;
  if (process.argv.includes('--desktop')) {
    const entry = join(trial, '在用程序');
    await symlink(base, entry, 'junction');
    desktop = spawn(join(entry, 'AgentTB.exe'), ['--data', join(entry, 'Library')], {
      cwd: entry, windowsHide: true, stdio: 'ignore',
    });
    await new Promise((resolve, reject) => {
      desktop.once('spawn', resolve);
      desktop.once('error', reject);
    });
    const history = join(library, '.desktop-ui', 'EBWebView', 'Default', 'History');
    const observedHistory = join(trial, 'desktop-history-snapshot.sqlite');
    await awaitWhen('WebView2 workbench loading through the junction', async () => {
      assert.equal(desktop.exitCode, null, 'desktop launcher exited before loading');
      let database;
      try {
        await copyFile(history, observedHistory);
        database = new DatabaseSync(observedHistory, { readOnly: true });
        const page = database.prepare('SELECT title FROM urls WHERE url = ?').get(state.url + '/');
        return page?.title?.startsWith('AgentTB · ');
      } catch {
        return false;
      } finally {
        database?.close();
      }
    }, 250);
    const reused = JSON.parse(await readFile(join(library, '.runtime.json'), 'utf8'));
    assert.equal(reused.pid, state.pid, 'desktop launcher reuses the service in the same Library');
    desktopThroughJunction = true;
  }
  const alias = join(work, basename(trial), archiveName, 'Library');
  const discovered = await runCommand(bundled, [join(base, 'dist', 'cli.mjs'), 'find', '分镜', '--data', alias, '--no-start'], { windowsHide: true });
  assert.ok(JSON.parse(discovered.stdout).total > 0, 'CLI locates the desktop library through a directory junction');
  await request('/settings', 'PATCH', { offline: true });
  const issued = await request('/flows/storyboard_demo/run', 'POST', { inputs: { title: '便携版本' } });
  const final = await awaitWhen('offline flow output', async () => {
    const run = await request('/runs/' + issued.id);
    if (['queued', 'running'].includes(run.status)) return null;
    return run;
  });
  assert.equal(final.status, 'success', final.error);
  const output = join(library, 'outputs', issued.id, '分镜清单.md');
  const content = await readFile(output, 'utf8');
  assert.match(content, /便携版本/);
  assert.match(content, /3\. 特写/);
  console.log(JSON.stringify({ launch: launcher, runtime: bundled, renamedLibrary: library, desktopThroughJunction, offline: final.status, output }, null, 2));
} finally {
  if (desktop?.exitCode === null) desktop.kill();
  if (state?.url) await fetch(state.url + '/api/shutdown', {
    method: 'POST', headers: { Authorization: 'Bearer ' + state.key, 'Content-Type': 'application/json' }, body: '{}',
  }).catch(() => {});
}
