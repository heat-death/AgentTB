import React from 'react';
import { Button, Field, Status } from './components.jsx';
import { InlineOperationProgress } from './operation-progress.jsx';
import { RequestFailure } from './request-failure.jsx';
import { SOURCE_BATCH_ACTIONS } from '../shared/source-batch.mjs';
import './source-batch.css';

const actionLabels = {
  check: '检查所选', download: '下载所选', apply: '更新所选',
};

const actionHints = {
  check: '核对上游版本和本机状态。',
  download: '使用每条来源已锁定或当前登记的版本。',
  apply: '先检查上游，再更新符合条件的库内副本。',
};

const results = {
  downloaded: '已下载', updated: '已更新', available: '发现更新',
  current: '状态一致', skipped: '已跳过', failed: '失败',
};

export function SourceBatchTools({ action, selectAction, selectedCount, visibleCount, allVisible,
  toggleVisible, clearSelection, execute, working, offline, operationId }) {
  return <section className="source-batch-tools" aria-label="批量选择">
    <div className="source-batch-tools-header">
      <Field label="批量操作">
        <select value={action} disabled={Boolean(working)} onChange={(event) => selectAction(event.target.value)}>
          {Object.entries(SOURCE_BATCH_ACTIONS).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
      </Field>
      <p>{actionHints[action]}{offline && ' · 离线模式已开启'}</p>
    </div>
    <div className="source-batch-selection">
      <div className="source-batch-scope">
        <strong>已选 {selectedCount} 项</strong>
        <small>当前搜索结果可选 {visibleCount} 项</small>
      </div>
      <div className="wrap-actions">
        <Button onClick={toggleVisible} disabled={!visibleCount || Boolean(working)}>
          {allVisible ? '取消选择当前结果' : '选择当前结果'}
        </Button>
        {!!selectedCount && <Button onClick={clearSelection} disabled={Boolean(working)}>清空</Button>}
        <Button variant="primary" onClick={execute}
          disabled={offline || !selectedCount || Boolean(working)}>{actionLabels[action]}</Button>
      </div>
    </div>
    {working && <InlineOperationProgress id={operationId} />}
  </section>;
}

export function SourceBatchResults({ result, sourceIds, open, retry, working, offline }) {
  const { action, rows } = result;
  const failed = rows.filter((item) => item.status === 'failed').map((item) => item.id);
  return <section className="source-batch-results" aria-label="本次批量结果">
    <div className="pane-title">
      <h2>{SOURCE_BATCH_ACTIONS[action]}结果</h2>
      {!!failed.length && <Button icon="refresh" disabled={offline || Boolean(working)} onClick={() => retry(action, failed)}>
        重试 {failed.length} 项失败
      </Button>}
    </div>
    <div className="source-batch-outcomes" aria-label="结果汇总">
      {Object.entries(results).map(([status, label]) => {
        const count = rows.filter((row) => row.status === status).length;
        return count ? <span key={status}>{label} <strong>{count}</strong></span> : null;
      })}
    </div>
    <ul className="source-batch-report">
      {rows.map((item) => <li key={item.id}>
        <div className="inline-result">
          <div><strong>{item.name}</strong>{item.reason && <small>{item.reason}</small>}</div>
          <Status status={item.status === 'downloaded' ? 'success' : item.status} text={results[item.status]} />
          {sourceIds.has(item.id) && <Button onClick={() => open(item.id)} aria-label={'查看来源 ' + item.name}>查看来源</Button>}
        </div>
        {item.status === 'failed' && <details className="batch-failure">
          <summary>{item.error}</summary>
          <RequestFailure error={{ message: item.error, code: item.code, details: item.details }} />
        </details>}
      </li>)}
    </ul>
  </section>;
}
