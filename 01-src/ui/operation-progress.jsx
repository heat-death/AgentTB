import React, { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { bytes } from './api.js';
import { operationSnapshot, subscribeOperations } from './operation-state.js';
import './operation-progress.css';

const hasTotal = (value) => Number.isFinite(value?.total) && value.total > 0 &&
  Number.isFinite(value.done) && value.done >= 0;
const integer = new Intl.NumberFormat('zh-CN');
const percentage = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function measured(value, exact = false) {
  if (!Number.isFinite(value?.done) || (!value.done && !hasTotal(value))) return '';
  if (value.unit === 'bytes') {
    const format = exact ? (count) => integer.format(count) + ' 字节' : bytes;
    return hasTotal(value) ? format(value.done) + ' / ' + format(value.total) : '已接收 ' + format(value.done);
  }
  const suffix = value.unit === 'files' ? ' 个文件' : ' 项';
  return hasTotal(value) ? integer.format(value.done) + ' / ' + integer.format(value.total) + suffix :
    '已处理 ' + integer.format(value.done) + suffix;
}

function primaryMeasure(operation) {
  const overall = operation.overall;
  if (hasTotal(overall) && overall.unit === 'bytes') return overall;
  if (hasTotal(operation) && operation.unit === 'bytes') return operation;
  return hasTotal(overall) ? overall : operation;
}

const OperationContext = createContext(null);

export function OperationProgressProvider({ children }) {
  const [inline, setInline] = useState(() => new Set());
  const claim = useCallback((id) => {
    setInline((old) => new Set([...old, id]));
    return () => setInline((old) => {
      const next = new Set(old);
      next.delete(id);
      return next;
    });
  }, []);
  const local = useSyncExternalStore(subscribeOperations, operationSnapshot);
  const [remote, setRemote] = useState([]);
  const active = useRef(false);
  active.current = local.length > 0 || remote.some(({ status }) => status === 'running');

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let polling = false;
    async function refresh() {
      if (controller.signal.aborted || polling) return;
      polling = true;
      try {
        const response = await fetch('/api/progress', { signal: controller.signal, cache: 'no-store' });
        if (response.ok) setRemote(await response.json());
      } catch {} finally {
        polling = false;
        clearTimeout(timer);
        if (!controller.signal.aborted) timer = setTimeout(refresh, active.current || operationSnapshot().length ? 500 : 2400);
      }
    }
    let localCount = operationSnapshot().length;
    function onLocalChange() {
      const count = operationSnapshot().length;
      if (count === localCount) return;
      localCount = count;
      clearTimeout(timer);
      void refresh();
    }
    const unsubscribe = subscribeOperations(onLocalChange);
    void refresh();
    return () => {
      clearTimeout(timer);
      unsubscribe();
      controller.abort();
    };
  }, []);

  const jobs = new Map(remote.filter((operation) => operation.status === 'running')
    .map((operation) => [operation.id, operation]));
  for (const operation of local) {
    const server = jobs.get(operation.id);
    jobs.set(operation.id, operation.transfer || !server ? operation : server);
  }
  return <OperationContext.Provider value={{ jobs, claim }}>
    {children}
    <OperationProgress jobs={jobs} inline={inline} />
  </OperationContext.Provider>;
}

function ProgressReading({ operation }) {
  const primary = primaryMeasure(operation);
  const value = hasTotal(primary) ? Math.min(primary.done, primary.total) : null;
  const count = measured(primary);
  const secondary = primary === operation ? operation.overall : operation;
  const secondaryCount = measured(secondary);
  const percent = value === null ? '' : percentage.format(Math.floor(value / primary.total * 1000) / 10) + '%';
  return <div className="operation-progress-card">
    <div className="operation-progress-heading">
      <strong title={operation.subject}>{operation.label}{operation.subject && ' · ' + operation.subject}</strong>
      {percent && <strong className="operation-percent">{percent}</strong>}
    </div>
    {value !== null && <progress aria-label={operation.label + ' · ' + (primary === operation ? operation.stage : '总体进度')}
      aria-valuetext={measured(primary, true) + '，' + percent} value={value} max={primary.total} />}
    <div className="operation-progress-reading">
      <small role="status">{operation.stage}</small>
      {count && <span title={measured(primary, true)}>{count}</span>}
    </div>
    {value === null && primary.unit === 'bytes' && <small className="operation-progress-secondary">上游未提供传输总量</small>}
    {secondaryCount && <small className="operation-progress-secondary" title={measured(secondary, true)}>{secondaryCount}</small>}
  </div>;
}

export function InlineOperationProgress({ id }) {
  const context = useContext(OperationContext);
  const claim = context?.claim;
  useEffect(() => id && claim ? claim(id) : undefined, [id, claim]);
  const operation = context?.jobs.get(id);
  return operation ? <div className="operation-progress-inline" aria-label="当前任务进度"><ProgressReading operation={operation} /></div> : null;
}

function OperationProgress({ jobs, inline }) {
  const visible = [...jobs.values()].filter((operation) => !inline.has(operation.id) && Date.now() - operation.startedAt >= 240);
  if (!visible.length) return null;
  return <aside className="operation-progress" aria-label="任务进度">
    {visible.map((operation) => <ProgressReading key={operation.id} operation={operation} />)}
  </aside>;
}
