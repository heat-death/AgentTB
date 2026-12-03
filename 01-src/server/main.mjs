import { spawn } from 'node:child_process';
import { appendFile, mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { createApp } from './app.mjs';
import { newId } from './store.mjs';

const bin = dirname(fileURLToPath(import.meta.url));
const parent = dirname(bin);
const flags = parseArgs({
  options: {
    data: { type: 'string' }, port: { type: 'string' }, 'no-browser': { type: 'boolean' }, empty: { type: 'boolean' },
  },
}).values;
const data = resolve(flags.data || process.env.AGENTTB_LIBRARY || join(parent, 'Library'));
const publicRoot = join(bin, 'public');
const runtimePath = join(data, '.runtime.json');
const locking = join(data, '.session.lock');
let app;
let lock;
let closing = false;

async function currentSession() {
  try {
    const info = JSON.parse(await readFile(runtimePath, 'utf8'));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url) || typeof info.key !== 'string') return null;
    const check = await fetch(info.url + '/api/health', {
      headers: { Authorization: 'Bearer ' + info.key }, signal: AbortSignal.timeout(600), redirect: 'error',
    });
    if (!check.ok) return null;
    const { library } = await check.json();
    return library === data || await realpath(library) === await realpath(data) ? info.url : null;
  } catch {
    return null;
  }
}

function browse(url) {
  if (flags['no-browser']) return;
  const executable = process.platform === 'win32' ? join(process.env.WINDIR || 'C:\\Windows', 'explorer.exe') :
    process.platform === 'darwin' ? 'open' : 'xdg-open';
  const browser = spawn(executable, [url], { stdio: 'ignore', detached: true, windowsHide: true, shell: false });
  browser.on('error', () => {});
  browser.unref();
}

async function reserve() {
  for (let attempt = 0; attempt < 35; attempt += 1) {
    try {
      lock = await open(locking, 'wx');
      await lock.writeFile(JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
      return '';
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const active = await currentSession();
      if (active) return active;
      let owner = null;
      try { owner = JSON.parse(await readFile(locking, 'utf8')); } catch {}
      if (Number.isInteger(owner?.pid) && owner.pid > 0) {
        try {
          process.kill(owner.pid, 0);
        } catch (problem) {
          if (problem.code === 'ESRCH') {
            try {
              await rename(locking, join(data, '.retired-' + newId('instance') + '.json'));
            } catch (moved) {
              if (moved.code !== 'ENOENT') throw moved;
            }
            continue;
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw new Error('工具库已有另一个启动进程，或上次启动留下了无法识别的锁。');
}

async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    if (app) await app.close();
  } finally {
    if (lock) {
      await lock.close();
      await unlink(runtimePath).catch(() => {});
      await unlink(locking).catch(() => {});
    }
  }
}

try {
  await mkdir(data, { recursive: true });
  const existing = await reserve();
  if (existing) {
    browse(existing);
    console.log(JSON.stringify({ url: existing, library: data, reused: true }));
  } else {
    const locations = { node: process.execPath, bridge: join(bin, 'mcp.mjs') };
    app = await createApp({ data, publicRoot, seed: !flags.empty, locations, catalogDirectory: true, onShutdown: shutdown });
    const port = Number(flags.port || 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口参数无效');
    const url = await app.listen(port);
    const temporary = join(data, '.state-' + newId('runtime') + '.json');
    await writeFile(temporary, JSON.stringify({ url, key: app.key, pid: process.pid }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, runtimePath);
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    console.log(JSON.stringify({ url, library: data, pid: process.pid }));
    browse(url);
  }
} catch (error) {
  console.error(error.message);
  try {
    await appendFile(join(data, '启动日志.txt'), new Date().toISOString() + '  ' + error.message + '\n', 'utf8');
  } catch {}
  await shutdown().catch(() => {});
  process.exitCode = 1;
}
