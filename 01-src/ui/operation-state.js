import { operationLabel } from '../shared/operations.mjs';

const active = new Map();
const listeners = new Set();
let snapshot = [];

function notify() {
  snapshot = [...active.values()];
  for (const listener of listeners) listener();
}

export function beginOperation(path, method) {
  const label = operationLabel(path, method);
  if (!label) return null;
  const entry = { id: crypto.randomUUID(), label, stage: '正在准备', status: 'running', startedAt: Date.now() };
  active.set(entry.id, entry);
  notify();
  return entry.id;
}

export function updateOperation(id, changes) {
  const entry = active.get(id);
  if (!entry) return;
  active.set(id, { ...entry, ...changes });
  notify();
}

export function finishOperation(id) {
  if (active.delete(id)) notify();
}

export function operationSnapshot() { return snapshot; }

export function subscribeOperations(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function downloadBlob(response, operation) {
  if (!operation || !response.body) return response.blob();
  const encoding = response.headers.get('content-encoding');
  let total = !encoding || encoding === 'identity' ? Number(response.headers.get('content-length')) || null : null;
  const reader = response.body.getReader();
  const chunks = [];
  let done = 0;
  let lastUpdate = 0;
  updateOperation(operation, { stage: '接收文件', done, total, unit: 'bytes', transfer: true });
  try {
    for (;;) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      chunks.push(value);
      done += value.byteLength;
      if (total !== null && done > total) total = null;
      const time = performance.now();
      if (time - lastUpdate >= 100) {
        updateOperation(operation, { done, total });
        lastUpdate = time;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks, { type: response.headers.get('content-type') || '' });
}
