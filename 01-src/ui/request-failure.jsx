import React, { useState, useSyncExternalStore } from 'react';
import { Button, IconButton, Notice, Overlay } from './components.jsx';
import { diagnose, getProblems, subscribeProblems } from './request-diagnostics.js';
import './request-failure.css';

function Details({ entry }) {
  const fields = [
    ['失败阶段', entry.stage], ['服务', entry.host], ['仓库', entry.repo],
    ['HTTP 状态', entry.status], ['错误代码', entry.code],
    ['下载上限', entry.limitBytes && (entry.limitBytes / 1_048_576).toFixed(0) + ' MiB'],
    ['归档大小', entry.expectedBytes && (entry.expectedBytes / 1_048_576).toFixed(1) + ' MiB'],
    ['已接收', entry.receivedBytes && (entry.receivedBytes / 1_048_576).toFixed(1) + ' MiB'],
    ['重试等待', entry.retryAfterSeconds && entry.retryAfterSeconds + ' 秒'],
  ].filter(([, value]) => value);
  return fields.length ? <dl className="request-detail">
    {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl> : null;
}

export function RequestFailure({ error, title, onRetry, children }) {
  const entry = diagnose(error);
  return <Notice variant="error" title={title || entry.message}>
    <div className="request-failure">
      {title && <p>{entry.message}</p>}
      {entry.cause && entry.cause !== entry.message && <p>{entry.cause}</p>}
      {entry.hint && <p>{entry.hint}</p>}
      <Details entry={entry} />
      {(onRetry || children) && <div className="wrap-actions">
        {onRetry && <Button icon="refresh" onClick={onRetry}>重试</Button>}{children}
      </div>}
    </div>
  </Notice>;
}

export function ErrorCenter() {
  const entries = useSyncExternalStore(subscribeProblems, getProblems, getProblems);
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState('');
  if (!entries.length) return null;
  async function copy(entry) {
    try {
      const { id, ...diagnostic } = entry;
      await navigator.clipboard.writeText(JSON.stringify(diagnostic, null, 2));
      setCopied('已复制诊断信息');
    } catch {
      setCopied('剪贴板不可用，可选择并复制诊断文字。');
    }
  }
  return <>
    <IconButton icon="error" className="topbar-problems" label="问题记录" onClick={() => { setCopied(''); setShow(true); }} />
    {show && <Overlay drawer title="问题记录" subtitle="本次会话的请求失败记录" onClose={() => setShow(false)}>
      <div className="request-history">
        {copied && <Notice>{copied}</Notice>}
        {entries.map((entry) => <section key={entry.id} className="request-history-item">
          <div className="pane-title"><h3>{entry.action}</h3><small>{new Date(entry.time).toLocaleTimeString('zh-CN')}</small></div>
          <strong>{entry.message}</strong>
          {entry.cause && entry.cause !== entry.message && <p>{entry.cause}</p>}
          {entry.hint && <p>{entry.hint}</p>}
          <Details entry={entry} />
          <Button icon="copy" onClick={() => copy(entry)}>复制诊断</Button>
        </section>)}
      </div>
    </Overlay>}
  </>;
}
