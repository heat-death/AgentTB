import { spawn } from 'node:child_process';
import { VERSION } from '../shared/catalog.mjs';
import { createInterface } from 'node:readline';
import { AppError, insist, record } from './errors.mjs';

const PROTOCOL = '2025-11-25';
const MAX_PROTOCOL_BYTES = 2 * 1024 * 1024;
const INITIALIZE = {
  protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'AgentTB', version: VERSION },
};

export function message(method, params, id) {
  return { jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) };
}

function rpcResult(response) {
  if (response?.error) throw new AppError(response.error.message || 'MCP 工具调用失败', 502, 'mcp_error');
  return response?.result;
}

export function callStdioMcp(command, args, options, toolName, toolArgs, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let finished = false;
    let received = 0;
    let stderr = '';
    const timer = setTimeout(() => finish(new AppError('MCP 工具调用超时', 504, 'timeout')), timeout);

    function finish(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      if (error) reject(error);
      else resolve(result);
    }

    function send(value) {
      if (!finished) child.stdin.write(JSON.stringify(value) + '\n');
    }

    child.once('error', finish);
    child.stdin.on('error', (error) => finish(error));
    child.stderr.on('data', (value) => { stderr = (stderr + value.toString()).slice(-2000); });
    child.stdout.on('data', (value) => {
      received += value.byteLength;
      if (received > MAX_PROTOCOL_BYTES) finish(new AppError('MCP 工具返回值超过 2 MB', 413, 'output_limit'));
    });
    child.once('exit', (code) => finish(new AppError('MCP 进程提前退出（' + code + '）' + (stderr ? '。' + stderr.trim().slice(0, 220) : ''), 502, 'mcp_exit')));
    lines.on('line', (line) => {
      if (finished) return;
      try {
        const value = JSON.parse(line);
        if (value.id === 1) {
          rpcResult(value);
          send(message('notifications/initialized'));
          send(message('tools/call', { name: toolName, arguments: toolArgs }, 2));
        } else if (value.id === 2) {
          finish(null, rpcResult(value));
        } else if (value.id !== undefined && value.method) {
          send({ jsonrpc: '2.0', id: value.id, error: { code: -32601, message: 'Method not available' } });
        }
      } catch (error) {
        finish(error instanceof AppError ? error : new AppError('MCP stdout 含无效 JSON-RPC 消息', 502, 'mcp_format'));
      }
    });
    send(message('initialize', INITIALIZE, 1));
  });
}

async function parseEventStream(response, id) {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let count = 0;
  try {
    while (reader) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.byteLength;
      insist(count <= MAX_PROTOCOL_BYTES, 'MCP 流式响应超过 2 MB', 413, 'output_limit');
      pending += decoder.decode(next.value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(pending);
      while (boundary) {
        const body = pending.slice(0, boundary.index).split(/\r?\n/).filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart()).join('\n');
        pending = pending.slice(boundary.index + boundary[0].length);
        if (body) {
          const payload = JSON.parse(body);
          if (payload.id === id) return payload;
        }
        boundary = /\r?\n\r?\n/.exec(pending);
      }
    }
    throw new AppError('MCP 流没有返回此次调用的结果', 502, 'mcp_format');
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

export async function limitedBody(response, maximum = MAX_PROTOCOL_BYTES) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      insist(size <= maximum, '响应内容超过 2 MB', 413, 'output_limit');
      parts.push(value);
    }
    return Buffer.concat(parts, size).toString('utf8');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function callHttpMcp(fetcher, url, tool, args, bearer, timeout) {
  const headers = {
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
  };
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const signal = AbortSignal.timeout(timeout);
  async function post(value) {
    const result = await fetcher(url, { method: 'POST', headers, signal, redirect: 'error', body: JSON.stringify(value) });
    if (result.headers.has('mcp-session-id')) headers['Mcp-Session-Id'] = result.headers.get('mcp-session-id');
    if (!result.ok) {
      await result.body?.cancel().catch(() => {});
      throw new AppError('MCP 服务返回 HTTP ' + result.status, 502, 'mcp_error');
    }
    if (value.id === undefined) {
      await result.body?.cancel().catch(() => {});
      return undefined;
    }
    const data = result.headers.get('content-type')?.includes('text/event-stream')
      ? await parseEventStream(result, value.id) : JSON.parse(await limitedBody(result));
    insist(record(data) && data.id === value.id, 'MCP 服务返回了不匹配的 JSON-RPC 消息', 502, 'mcp_format');
    return rpcResult(data);
  }
  const initialized = await post(message('initialize', INITIALIZE, 1));
  headers['MCP-Protocol-Version'] = typeof initialized?.protocolVersion === 'string' ? initialized.protocolVersion : PROTOCOL;
  await post(message('notifications/initialized'));
  return post(message('tools/call', { name: tool, arguments: args }, 2));
}
