import { reportRequestError } from './request-diagnostics.js';
import { beginOperation, downloadBlob, finishOperation } from './operation-state.js';

export class RequestError extends Error {
  constructor(payload, status) {
    super(payload.error || '操作失败');
    this.name = 'RequestError';
    this.status = status;
    this.code = payload.code;
    this.details = payload.details;
  }
}

export async function api(path, method = 'GET', body, options = {}) {
  const raw = body instanceof Blob;
  const operation = beginOperation(path, method);
  if (operation) options.onOperation?.(operation);
  let response;
  try {
    response = await fetch('/api' + path, {
      method, signal: options.signal,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/zip' : 'application/json' }),
        ...(operation ? { 'X-AgentTB-Operation': operation } : {}),
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({ error: '请求失败（' + response.status + '）' }));
      throw new RequestError(payload, response.status);
    }
    return options.download ? await downloadBlob(response, operation) : await response.json();
  } catch (error) {
    if (error.name === 'AbortError' || options.signal?.aborted) throw error;
    const problem = error instanceof RequestError ? error : new RequestError(response ? {
      error: '未能完整读取 AgentTB 返回的数据', code: 'response_read_failed',
      details: { stage: '读取响应', cause: '返回内容不完整或格式不正确', action: '可重试此操作。' },
    } : {
      error: '未能连接 AgentTB 本地服务', code: 'local_service_unavailable',
      details: { stage: '连接本地服务', cause: '当前窗口未收到服务响应', action: '确认 AgentTB 正在运行，再刷新窗口重试。' },
    }, response?.status || 0);
    reportRequestError(problem, path, method);
    throw problem;
  } finally {
    finishOperation(operation);
  }
}

export const encoded = (data) => encodeURIComponent(data ?? '');

export function previewURL(asset, path, download = false) {
  const revision = [asset.revision, asset.source?.version].filter(Boolean).join('-');
  return '/api/assets/' + encoded(asset.id) + '/raw?path=' + encoded(path) + '&v=' + encoded(revision) + (download ? '&download=true' : '');
}

export function coverFile(asset) {
  if (!asset.available) return '';
  if (asset.cover) return asset.cover;
  return /\.(?:avif|gif|jpe?g|png|webp)$/i.test(asset.file || '') ? asset.file : '';
}
export const time = (value) => value ? new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(new Date(value)) : '—';

export const bytes = (value) => {
  if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB';
  if (value >= 1024) return (value / 1024).toFixed(1) + ' KB';
  return value + ' B';
};

export function sourceName(source) {
  const acquisition = source?.acquisition ?? source;
  if (acquisition?.kind === 'github' && acquisition.status === 'reference') return 'GitHub · 待下载';
  if (acquisition?.kind === 'web') return new URL(acquisition.url).hostname;
  if (acquisition?.kind === 'harness' && acquisition.hosts?.length) return acquisition.hosts.map(({ name }) => name).join(' / ');
  return {
    github: 'GitHub', local: '本地导入', harness: '本机软件', seed: '内置示例', custom: '自研',
  }[acquisition?.kind] ?? '来源待确认';
}

export function saveFile(name, data, type = 'application/json') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const element = document.createElement('a');
  element.href = url;
  element.download = name;
  document.body.append(element);
  element.click();
  element.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function parseJson(text, message = '请输入有效 JSON') {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(message);
  }
}

export async function safeCopy(value) {
  await navigator.clipboard.writeText(value);
}
