import React, { useEffect, useRef, useState } from 'react';
import { Blank, Button, Icon, Notice, Overlay, Segments, Status } from './components.jsx';
import { api, encoded, time } from './api.js';
import { ActivityCharts, ActivityStats, eventWindows } from './activity-charts.jsx';
import { RequestFailure } from './request-failure.jsx';

const actionNames = {
  run_tool: '执行工具', read_asset: '读取资产', run_flow: '运行工作流', import: '导入资源', update: '更新来源',
  update_found: '发现更新', link_upstream: '修改 GitHub 关联', restore_download: '下载锁定版本', archive: '移到回收区', restore_asset: '恢复资产',
  availability: '修改启用状态', edit: '编辑工具', file_edit: '更新文件', rollback: '切换版本',
  browse_catalog: '查询工具目录', save_flow: '保存工作流', flow_permissions: '调整流程权限', save_harness: '配置软件接入', sync_harness: '同步工具', native_install: '安装 Skill', mcp_test: '验证 MCP 接入',
  export_library: '导出工具包', import_library: '导入工具包',
};
const terminal = new Set(['success', 'failed', 'cancelled', 'interrupted']);

const logKinds = [
  { id: 'all', label: '全部记录', icon: 'layers' },
  { id: 'call', label: '实际调用', icon: 'play' },
  { id: 'library', label: '工具库操作', icon: 'history' },
];
const views = [
  { id: 'mixed', label: '组合视图', icon: 'layout' },
  { id: 'trend', label: '趋势', icon: 'chart' },
  { id: 'distribution', label: '分布', icon: 'layers' },
  { id: 'latency', label: '耗时', icon: 'clock' },
  { id: 'details', label: '明细', icon: 'list' },
];

export function ActivityScreen({ onRunDetail, onAsset }) {
  const [tab, select] = useState('all');
  const [view, setView] = useState('mixed');
  const [period, setPeriod] = useState('week');
  const [query, setQuery] = useState('');
  const [status, filter] = useState('');
  const [selection, setSelection] = useState(null);
  const [page, setPage] = useState(() => ({ items: [], last: null, capturedAt: Date.now() }));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const request = useRef(null);
  const range = eventWindows[period];
  const cutoff = range ? page.capturedAt - range : 0;

  async function load(more = false) {
    if (more && !page.last) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const capturedAt = more ? page.capturedAt : Date.now();
      const since = range ? capturedAt - range : 0;
      let last = more ? page.last : null;
      const fresh = [];
      const limit = 200;
      const pageCount = more || !since ? 1 : 5;
      for (let batch = 0; batch < pageCount; batch++) {
        const params = new URLSearchParams({ limit: String(limit) });
        if (tab !== 'all') params.set('category', tab);
        if (last) params.set('before', String(last));
        const events = await api('/events?' + params, 'GET', undefined, { signal: controller.signal });
        const relevant = since ? events.filter((item) => Date.parse(item.time) >= since) : events;
        fresh.push(...relevant);
        last = events.length === limit && relevant.length === events.length ? events.at(-1).seq : null;
        if (!last) break;
      }
      if (!controller.signal.aborted) {
        setPage((previous) => ({ items: more ? [...previous.items, ...fresh] : fresh, last, capturedAt }));
      }
    } catch (problem) {
      if (!controller.signal.aborted) setError(problem.message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    setPage((previous) => ({ ...previous, items: [], last: null }));
    void load();
    return () => request.current?.abort();
  }, [tab, period]);

  const term = query.trim().toLowerCase();
  const visible = page.items.filter((item) => (!status || item.status === status) &&
    [item.subject, item.actor, item.clientId, item.error, actionNames[item.action]].join(' ').toLowerCase().includes(term));
  const records = selection ? visible.filter(selection.match) : visible;
  const action = (item) => actionNames[item.action] || item.action;
  const clearChartFilter = () => setSelection(null);
  const pick = (next) => setSelection((previous) => previous?.key === next.key ? null : next);
  return <div className="workspace activity-workspace" data-enter>
    <div className="page-heading"><div><h1>调用记录</h1><p>查看趋势、发起方与执行结果。</p></div>
      <div className="heading-actions"><Button icon="refresh" onClick={() => { clearChartFilter(); void load(); }} busy={busy}>刷新</Button></div>
    </div>
    <div className="table-controls activity-event-controls">
      <Segments tabs={logKinds} value={tab} onChange={(next) => {
        if (next !== tab) { filter(''); clearChartFilter(); select(next); }
      }} label="记录类型" />
      <div className="inline-form activity-filters">
        <input aria-label="搜索记录" value={query} placeholder="工具或发起方" onChange={(event) => { clearChartFilter(); setQuery(event.target.value); }} />
        <select aria-label="筛选结果" value={status} onChange={(event) => { clearChartFilter(); filter(event.target.value); }}>
          <option value="">所有结果</option><option value="success">成功</option><option value="failed">失败</option>
          <option value="denied">已拒绝</option><option value="cancelled">已停止</option><option value="interrupted">已中断</option>
        </select>
        <select aria-label="统计时间" value={period} onChange={(event) => { clearChartFilter(); setPeriod(event.target.value); }}>
          <option value="day">最近 24 小时</option><option value="week">最近 7 天</option>
          <option value="month">最近 30 天</option><option value="all">全部时间</option>
        </select>
      </div>
    </div>
    {error && <Notice variant="error">{error}</Notice>}
    <div className="activity-views">
      <Segments tabs={views} value={view} onChange={(next) => { clearChartFilter(); setView(next); }} label="数据视图" />
      {page.last && <small>统计基于已加载的 {page.items.length} 条记录</small>}
    </div>
    {!!visible.length && view !== 'details' && <>
      <ActivityStats items={visible} />
      <ActivityCharts view={view} items={visible} period={period} cutoff={cutoff} capturedAt={page.capturedAt}
        mixed={tab === 'all'} selection={selection} choose={pick} />
    </>}
    {busy && !page.items.length && <div className="loading-inline" role="status"><Icon name="loading" className="spin" />正在加载记录</div>}
    <section className="activity-records" aria-label="记录明细">
      {(!!records.length || selection) && <header className="activity-record-heading">
        <h2>记录明细 <span>{records.length} 条</span></h2>
        {selection && <Button icon="close" onClick={clearChartFilter}>清除筛选 · {selection.label}</Button>}
      </header>}
      {!records.length && !busy && <Blank icon="history" title={page.items.length ? '没有匹配的记录' : '这段时间暂无记录'}
        description={tab === 'call' ? '运行工作流或工具后，调用结果会显示在这里。' : '调用和工具库操作会写入本机记录。'} />}
      {!!records.length && <div className="list-panel table-shell">
        <table className="activity-table"><thead><tr><th>工具或流程</th><th>发起方</th><th>结果</th><th>耗时</th><th>时间</th></tr></thead>
          <tbody>{records.map((item) => <tr key={item.seq}>
            <td><div className="event-main">
              <span className={'event-icon ' + (item.status === 'failed' || item.status === 'denied' ? 'event-error' : '')}>
                <Icon name={item.action === 'run_flow' ? 'workflow' : item.category === 'call' ? 'terminal' : 'history'} size={16} />
              </span>
              <div>{item.runId || item.assetId ? <button type="button" className="event-title" onClick={() => item.runId ? onRunDetail(item.runId) : onAsset(item.assetId)}>{item.subject}</button>
                : <strong>{item.subject}</strong>}
                <small>{action(item)}{item.version ? ' · ' + String(item.version).slice(0, 12) : ''}</small>
                {item.error && <small className="danger-text">{item.error}</small>}
              </div>
            </div></td>
            <td>{item.actor}</td><td><Status status={item.status} /></td>
            <td className="monospace">{Number.isFinite(item.duration) ? item.duration + ' ms' : '—'}</td>
            <td>{time(item.time)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {page.last && <div className="align-end"><Button busy={busy} onClick={() => load(true)}>加载更早记录</Button></div>}
    </section>
  </div>;
}

export function RunDrawer({ id, onClose }) {
  const [run, setRun] = useState(null);
  const [error, setError] = useState('');
  const [current, select] = useState('');
  useEffect(() => {
    let closed = false;
    let timer;
    async function tick() {
      try {
        const record = await api('/runs/' + encoded(id));
        if (closed) return;
        setRun(record);
        if (!terminal.has(record.status)) timer = setTimeout(tick, 400);
      } catch (error) { if (!closed) setError(error.message); }
    }
    void tick();
    return () => { closed = true; clearTimeout(timer); };
  }, [id]);
  return <Overlay drawer title={run?.flowName || '运行详情'} subtitle={run ? '版本 ' + run.version + ' · ' + run.actor : ''}
    icon={<span className="dialog-symbol"><Icon name="workflow" size={20} /></span>} onClose={onClose}
    footer={<Button onClick={onClose}>关闭</Button>}>
    {error && <Notice variant="error">{error}</Notice>}
    {run && <div className="form-stack">
      <dl className="meta-list">
        <div><dt>状态</dt><dd><Status status={run.status} /></dd></div>
        <div><dt>开始时间</dt><dd>{time(run.createdAt)}</dd></div>
        <div><dt>运行标识</dt><dd className="monospace">{run.id}</dd></div>
      </dl>
      {run.error && <RequestFailure error={{ message: run.error, code: run.errorCode }} title="流程未完成" />}
      <h3>节点结果</h3>
      <div className="run-steps">
        {run.nodes.map((item) => <details key={item.id} open={current === item.id || Boolean(item.file)} onToggle={(event) => {
          if (event.currentTarget.open && !item.file) select(item.id);
        }}>
          <summary><span>{item.title}</span><Status status={item.status} /><small>{item.duration} ms</small></summary>
          {item.error && <RequestFailure error={{ message: item.error, code: item.errorCode, details: { stage: item.title } }} />}
          {item.result !== undefined && <pre className="code-block">{typeof item.result === 'string' ? item.result : JSON.stringify(item.result, null, 2)}</pre>}
          {item.file && <a className="button button-default" download
            href={'/api/runs/' + encoded(run.id) + '/download?file=' + encoded(item.file)}><Icon name="download" size={17} />{item.file}</a>}
        </details>)}
      </div>
    </div>}
  </Overlay>;
}
