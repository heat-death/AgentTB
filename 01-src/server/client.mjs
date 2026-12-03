import { spawn } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const bin = dirname(fileURLToPath(import.meta.url));
export const defaultData = () => resolve(process.env.AGENTTB_LIBRARY || join(dirname(bin), 'Library'));

export function clientError(message, code, details) {
  return Object.assign(new Error(message), { code, details });
}

async function locate(data) {
  try {
    const state = JSON.parse(await readFile(join(data, '.runtime.json'), 'utf8'));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(state.url) || typeof state.key !== 'string') return null;
    const check = await fetch(state.url + '/api/health', {
      headers: { Authorization: 'Bearer ' + state.key }, signal: AbortSignal.timeout(500), redirect: 'error',
    });
    if (!check.ok) return null;
    const { library } = await check.json();
    return library === data || await realpath(library) === await realpath(data) ? state : null;
  } catch {
    return null;
  }
}

export async function connect(options = {}) {
  const data = resolve(options.data || defaultData());
  let state = await locate(data);
  if (!state && options.start !== false) {
    const processHandle = spawn(process.execPath, [join(bin, 'server.mjs'), '--no-browser', '--data', data], {
      stdio: 'ignore', detached: true, windowsHide: true, shell: false,
    });
    processHandle.once('error', () => {});
    processHandle.unref();
    for (let attempt = 0; attempt < 36 && !state; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      state = await locate(data);
    }
  }
  if (!state) throw clientError('AgentTB 未运行。请启动程序并检查同一个 Library 目录。', 'not_running');
  if (options.client && !options.key) throw clientError('需要该客户端的接入令牌。', 'missing_key');
  return async function api(method, path, body) {
    if (!path.startsWith('/api/') || path.startsWith('//')) throw clientError('只支持 AgentTB API 路径', 'invalid_path');
    const headers = { Authorization: 'Bearer ' + (options.client ? options.key : state.key) };
    if (options.client) headers['X-AgentTB-Client'] = options.client;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const reply = await fetch(state.url + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(125_000), redirect: 'error',
    });
    const result = await reply.json();
    if (!reply.ok) throw clientError(result.error || '请求失败', result.code, result.details);
    return result;
  };
}
