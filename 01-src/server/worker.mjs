import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { clientError } from './client.mjs';
import { findCommand } from './runtime.mjs';

const tools = {
  codex: ['codex', '@openai/codex'],
  claude: ['claude', '@anthropic-ai/claude-code'],
  hermes: ['hermes'],
  deepseek: ['dsh', '@deepseek-ai/dsh'],
  custom: [],
};

async function npmEntry(executable, packageName) {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory) continue;
    const root = resolve(directory.replace(/^"|"$/g, ''), 'node_modules', packageName);
    try {
      const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
      const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[executable];
      if (typeof bin !== 'string') continue;
      const entry = resolve(root, bin);
      if (relative(root, entry).startsWith('..') || !(await stat(entry)).isFile()) continue;
      return entry;
    } catch {
      // This PATH entry does not contain the installed package.
    }
  }
  return '';
}

export async function resolveWorker(flags) {
  const { adapter, client, command, once } = flags;
  if (!client) throw clientError('请用 --client 指定 Harness，并提供该客户端的接入令牌', 'missing_worker_client');
  if (!Object.hasOwn(tools, adapter)) {
    throw clientError('请用 --adapter 选择 codex、claude、hermes、deepseek 或 custom', 'invalid_worker_adapter');
  }
  if (!flags.cwd || !isAbsolute(flags.cwd) || !(await stat(flags.cwd).catch(() => null))?.isDirectory()) {
    throw clientError('请用 --cwd 指定已存在的本地工作目录绝对路径', 'invalid_worker_cwd');
  }
  if (adapter === 'custom' && !command) throw clientError('custom 需要用 --command 指定本地程序', 'missing_worker_command');

  const [executable, packageName] = tools[adapter];
  const selected = command
    ? await findCommand(command)
    : await findCommand(executable) || (packageName ? await npmEntry(executable, packageName) : '');
  if (!selected) throw clientError('找不到适配器程序，请安装对应 CLI 或用 --command 指定本地入口', 'worker_command_not_found');
  const extension = extname(selected).toLowerCase();
  const script = ['.js', '.mjs', '.cjs'].includes(extension);
  if (process.platform === 'win32' && !script && !['.exe', '.com'].includes(extension)) {
    throw clientError('Windows 工作进程需要原生可执行文件或 Node.js 入口', 'worker_command_type');
  }
  return {
    adapter, cwd: resolve(flags.cwd), once: once === true,
    executable: script ? process.execPath : selected,
    baseArgs: script ? [selected] : [],
  };
}

function taskBody(job) {
  return job.input === null ? job.prompt : job.prompt + '\n\n上游输入（JSON 数据）\n' + JSON.stringify(job.input);
}

function invocation(adapter, job) {
  switch (adapter) {
    case 'codex':
      return { args: ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', '--json', '-'], input: taskBody(job) };
    case 'claude':
      return { args: ['-p', '--permission-mode', 'plan', '--no-session-persistence', '--output-format', 'json'], input: taskBody(job) };
    case 'hermes':
      return { args: ['chat', '--query-file', '-', '--format', 'stream-json'], input: taskBody(job) };
    case 'deepseek':
      return { args: ['--profile', 'headless', '--permission-mode', 'read-only', '--approval-policy', 'never', '-'], input: taskBody(job) };
    default: {
      const { id, runId, nodeId, prompt, input } = job;
      return { args: [], input: JSON.stringify({ id, runId, nodeId, prompt, input }) };
    }
  }
}

function parseOutput(adapter, stdout) {
  try {
    if (adapter === 'custom') return JSON.parse(stdout);
    let text;
    if (adapter === 'deepseek') {
      text = stdout;
    } else if (adapter === 'claude') {
      const response = JSON.parse(stdout);
      if (response.is_error !== false) throw new Error('Claude Code returned an error');
      text = response.result;
    } else {
      const events = stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
      if (adapter === 'codex') {
        if (events.at(-1)?.type !== 'turn.completed') throw new Error('Codex turn incomplete');
        text = events.findLast((event) => event.type === 'item.completed' && event.item?.type === 'agent_message')?.item.text;
      } else {
        const response = events.at(-1);
        if (response?.type !== 'result' || response.exit_code !== 0) throw new Error('Hermes turn incomplete');
        text = response.text;
      }
    }
    if (typeof text === 'string' && text.trim()) return { text: text.trim() };
  } catch {
    // Only the documented final answer is returned, never the full Harness transcript.
  }
  throw clientError('Harness 未返回有效结果，请确认登录状态与 CLI 版本', 'worker_output');
}

function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const binary = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const stop = spawn(binary, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    stop.once('error', () => child.kill());
    stop.once('exit', (code) => { if (code !== 0) child.kill(); });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill();
    }
  }
}

async function runChild(options, job, signal) {
  signal.throwIfAborted();
  const { args, input } = invocation(options.adapter, job);
  const stdout = await new Promise((done, reject) => {
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'AGENTTB_CLIENT_KEY'));
    const child = spawn(options.executable, [...options.baseArgs, ...args], {
      cwd: options.cwd, stdio: ['pipe', 'pipe', 'ignore'], env: childEnv,
      shell: false, windowsHide: true, detached: process.platform !== 'win32',
    });
    let length = 0;
    const chunks = [];
    const stop = () => stopChild(child);
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (chunk) => {
      length += chunk.length;
      if (length <= 8 * 1024 * 1024) chunks.push(chunk);
      else if (chunks.length) {
        chunks.length = 0;
        stop();
      }
    });
    child.stdin.on('error', () => {});
    child.once('error', () => reject(clientError('无法启动 Harness 适配器，请检查程序和工作目录', 'worker_spawn')));
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(signal.reason);
      else if (length > 8 * 1024 * 1024) reject(clientError('Harness 输出过大', 'worker_output_size'));
      else if (code !== 0) reject(clientError('Harness 执行失败（退出码 ' + (code ?? 'signal') + '），请检查本机 CLI 登录和配置', 'worker_exit'));
      else done(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(input);
  });
  const result = parseOutput(options.adapter, stdout);
  if (Buffer.byteLength(JSON.stringify(result)) > 256 * 1024) {
    throw clientError('Harness 结果超过 256 KiB', 'worker_output_size');
  }
  return result;
}

async function watchJob(queue, job, signal, stopped) {
  try {
    while (!signal.aborted) {
      await delay(750, undefined, { signal });
      const state = await queue.status(job.id, { leaseToken: job.leaseToken });
      if (!state.active) {
        stopped.abort(state.status);
        return;
      }
    }
  } catch {
    if (!signal.aborted) stopped.abort('disconnected');
  }
}

async function executeJob(queue, options, job, shutdown) {
  const stopped = new AbortController();
  const watch = new AbortController();
  const timeout = AbortSignal.timeout(Math.max(0, Date.parse(job.deadlineAt) - Date.now()));
  const signal = AbortSignal.any([shutdown, stopped.signal, timeout]);
  const watching = watchJob(queue, job, watch.signal, stopped);
  let completion;
  try {
    completion = { ok: true, result: await runChild(options, job, signal) };
  } catch (error) {
    completion = { ok: false, error: shutdown.aborted ? 'Harness 工作进程已停止' : error?.code ? error.message : 'Harness 适配器执行失败' };
  } finally {
    watch.abort();
    await watching;
  }
  if (stopped.signal.aborted || timeout.aborted) return { id: job.id, status: stopped.signal.reason ?? 'expired' };
  const result = await queue.complete(job.id, { leaseToken: job.leaseToken, ...completion });
  return { id: job.id, status: result.status };
}

export async function pollWorker(queue, options, signal, report = () => {}) {
  while (!signal.aborted) {
    const { job } = await queue.claim();
    const result = job ? await executeJob(queue, options, job, signal) : { status: 'idle' };
    if (options.once) return result;
    if (job) report(result);
    else if (!signal.aborted) await delay(850, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
  }
  return { status: 'stopped' };
}

export async function runWorker(api, flags) {
  const options = await resolveWorker(flags);
  const queue = {
    claim: () => api('POST', '/api/workers/claim', {}),
    status: (id, body) => api('POST', '/api/workers/' + encodeURIComponent(id) + '/status', body),
    complete: (id, body) => api('POST', '/api/workers/' + encodeURIComponent(id) + '/complete', body),
  };
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    return await pollWorker(queue, options, stop.signal, (result) => console.log(JSON.stringify(result)));
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
