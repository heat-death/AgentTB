import React, { useEffect, useState } from 'react';
import { Blank, Button, Field, Icon, Notice, Overlay, Status, Switch } from './components.jsx';
import { api, encoded, sourceName, time } from './api.js';
import './source-row-actions.css';
import { SourceBatchResults, SourceBatchTools } from './source-batch.jsx';
import { sourceBatchBlock } from '../shared/source-batch.mjs';
import { RequestFailure } from './request-failure.jsx';
import { diagnose } from './request-diagnostics.js';
import { InlineOperationProgress } from './operation-progress.jsx';
import { PackageInspection } from './package-inspection.jsx';

const abbreviate = (value) => value && value.length > 12 ? value.slice(0, 9) : value || '待解析';

export function UpstreamEditor({ source, changed, toast, onClose, remove = false }) {
  const [editing, setEditing] = useState(Boolean(onClose));
  const [url, setUrl] = useState(source.url || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const next = remove ? '' : url;
      await api('/sources/' + encoded(source.id) + '/upstream', 'POST', { url: next });
      await changed();
      setEditing(false);
      toast(next.trim() ? '已保存 GitHub 关联' : '已解除 GitHub 关联');
      onClose?.();
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }
  if (!editing) return <div className="wrap-actions source-controls"><Button icon="branch" onClick={() => {
    setUrl(source.url || '');
    setEditing(true);
  }}>{source.githubLinked ? '编辑 GitHub 关联' : '关联 GitHub'}</Button></div>;
  return <form className="form-stack source-controls" onSubmit={save}>
    {remove ? <p>解除后会停止跟踪这个仓库，工具、本地文件和版本记录都保留。</p> :
      <Field label="GitHub 上游地址"><input value={url} placeholder="https://github.com/组织/仓库"
        disabled={busy} onChange={(event) => setUrl(event.target.value)} /></Field>}
    {error && <Notice variant="error">{error}</Notice>}
    <div className="align-end wrap-actions">
      <Button onClick={() => { setEditing(false); setError(''); onClose?.(); }} disabled={busy}>取消</Button>
      <Button type="submit" variant="primary" className={remove ? 'danger-text' : ''} busy={busy}
        disabled={Boolean(onClose) && !remove && !url.trim()}>{remove ? '解除关联' : '保存关联'}</Button>
    </div>
  </form>;
}

export function SourceControls({ source, changed, offline, toast, onImport, active = true, installed = source.available }) {
  const [working, setWorking] = useState('');
  const [operationId, setOperationId] = useState('');
  const [error, setError] = useState('');
  const [diff, setDiff] = useState(null);
  const [conflict, setConflict] = useState(null);
  const [snapshot, setSnapshot] = useState('');
  const readyToAdopt = Boolean(diff && diff.version === source.pendingVersion);
  const apply = () => perform('apply', { adoptVersion: readyToAdopt ? diff.version : undefined });
  const lockedSnapshot = source.versions.find(({ version }) => version === source.lockedVersion);
  async function perform(action, body = {}) {
    setError('');
    setWorking(action);
    setOperationId('');
    try {
      if (action === 'auto') {
        await api('/sources/' + encoded(source.id), 'PATCH', body);
      } else {
        const result = await api('/sources/' + encoded(source.id) + '/' + action, 'POST', body, { onOperation: setOperationId });
        if (action === 'compare') setDiff(result);
        if (action === 'check') { setDiff(null); setConflict(null); }
        if (action === 'pin') toast(body.pinned ? '已锁定当前版本' : '已取消版本锁定');
        if (['apply', 'latest', 'restore', 'rollback'].includes(action)) {
          setConflict(null);
          setDiff(null);
          toast(result.reused ? '本地已是指定版本' : action === 'rollback' ? '已切换到指定版本' : '已下载并保存版本');
        }
      }
      if (action !== 'compare') await changed();
    } catch (problem) {
      if (problem.code === 'update_conflict') setConflict({ action, body, files: problem.details?.files });
      else setError({ problem, action, body });
    } finally {
      setWorking('');
    }
  }
  return <div className="form-stack source-controls">
    <PackageInspection key={source.id + ':' + (source.lockedVersion || '')} source={source} offline={offline} disabled={Boolean(working)} />
    {installed && <div className="setting-row">
      <div><strong>纳入定时更新</strong><p>适用于设置中的「已选来源」范围。</p></div>
      <Switch checked={source.autoUpdate} label="纳入定时更新" onChange={(value) => perform('auto', { autoUpdate: value })} disabled={Boolean(working)} />
    </div>}
    <div className="wrap-actions">
      {installed && <Button icon="refresh" busy={working === 'check'} disabled={offline || Boolean(working)} onClick={() => perform('check')}>检查更新</Button>}
      {source.kind === 'github' && (source.lockedVersion || !source.available && !source.canDownloadLatest) &&
        (lockedSnapshot && source.lockedVersion !== source.version
          ? <Button icon="history" onClick={() => perform('rollback', { snapshot: lockedSnapshot.id })}
            disabled={Boolean(working)}>切换到锁定版本</Button>
          : (!source.available || source.lockedVersion !== source.version) && <Button icon="download"
            disabled={offline || Boolean(working)} onClick={() => perform('restore')}>
            {working === 'restore' ? '正在下载锁定版本…' : '下载锁定版本'}</Button>)}
      {source.canDownloadLatest && <Button icon="download" variant="primary"
        disabled={offline || Boolean(working)} onClick={() => perform('latest')}>
        {working === 'latest' ? '正在下载最新版本…' : '下载最新版本'}</Button>}
      {installed && source.pendingVersion && <>
        <Button icon="files" busy={working === 'compare'} disabled={offline || Boolean(working)} onClick={() => perform('compare')}>查看差异</Button>
        {source.kind !== 'github' && source.canApplyUpstream && <Button icon="download" variant="primary" busy={working === 'apply'}
          disabled={offline || Boolean(working) || source.needsUpstreamAdoption && !readyToAdopt}
          onClick={() => apply()}>{source.needsUpstreamAdoption ? '采用此上游版本' : '应用更新'}</Button>}
      </>}
    </div>
    {active && <InlineOperationProgress id={operationId} />}
    {installed && source.kind === 'github' && source.version && <div className="setting-row">
      <div><strong>版本锁定</strong><p>{source.lockedVersion
        ? '已记录版本 ' + abbreviate(source.lockedVersion) + (source.pinned ? ' · 当前版本受锁定保护' : '')
        : '锁定当前版本后，定时任务会继续检查，不切换当前快照。'}</p></div>
      <Switch checked={source.pinned} label="锁定当前版本" disabled={Boolean(working)}
        onChange={(pinned) => perform('pin', { pinned })} />
    </div>}
    {source.needsUpstreamAdoption && <p className="muted-small">{source.canApplyUpstream
      ? '首次采用上游前请查看差异。采用后可以回滚到原快照。' : '此来源可跟踪上游。复制到工具库后可采用上游版本。'}</p>}
    {installed && source.lastChecked && <p className="muted-small">上次检查 {time(source.lastChecked)}{source.pendingVersion
      ? ' · 发现版本 ' + abbreviate(source.pendingVersion) : !source.lastError ? ' · 与所跟踪的版本一致' : ''}</p>}
    {source.lastError && !error && <RequestFailure title="上次操作未完成" error={{ message: source.lastError,
      details: source.lastErrorDetails, code: source.lastErrorDetails?.code }}>
      {onImport && diagnose({ details: source.lastErrorDetails }).recoveryUrl && <Button icon="download"
        onClick={() => onImport({ method: 'github', url: diagnose({ details: source.lastErrorDetails }).recoveryUrl })}>导入较小的构建目录</Button>}
    </RequestFailure>}
    {offline && <Notice>离线模式下可查看版本和回滚本地快照。</Notice>}
    {diff && <div className="diff-summary">
      <h3>文件差异 <span>{abbreviate(diff.version)}</span></h3>
      {[['新增', diff.added], ['修改', diff.changed], ['上游移除', diff.removed], ['与本地修改冲突', diff.conflicts]].map(([name, files]) =>
        <details key={name} open={files.length > 0 && files.length < 9}><summary>{name} · {files.length}</summary>
          {files.length ? <ul>{files.map((file) => <li key={file}>{file}</li>)}</ul> : <p>无</p>}</details>)}
    </div>}
    {conflict && <Notice title="上游和本地修改相撞" variant="error">
      <p className="monospace">{conflict.files?.join('、')}</p>
      <div className="wrap-actions">
        <Button disabled={Boolean(working)} onClick={() => perform(conflict.action, { ...conflict.body, conflict: 'keep' })}>保留本地修改</Button>
        <Button disabled={Boolean(working)} onClick={() => perform(conflict.action, { ...conflict.body, conflict: 'upstream' })}>使用上游文件</Button>
      </div>
    </Notice>}
    {source.versions.length > 1 && <div className="field"><span>已下载的历史版本</span>
      <div className="inline-form"><select value={snapshot} aria-label="历史快照" onChange={(event) => setSnapshot(event.target.value)}>
        <option value="">选择快照</option>
        {[...source.versions].reverse().map((item) => <option key={item.id} value={item.id}>{abbreviate(item.version)} · {time(item.time)}</option>)}
      </select><Button disabled={!snapshot || Boolean(working)} busy={working === 'rollback'} onClick={() => perform('rollback', { snapshot })}>切换版本</Button></div>
    </div>}
    {error && <RequestFailure error={error.problem} title={['restore', 'latest'].includes(error.action) ? '下载未完成' : '来源操作未完成'}
      onRetry={!offline && !working && (error.problem.status >= 500 || error.problem.status === 408 || error.problem.status === 429)
        ? () => perform(error.action, error.body) : undefined}>
      {onImport && diagnose(error.problem).recoveryUrl && <Button icon="download"
        onClick={() => onImport({ method: 'github', url: diagnose(error.problem).recoveryUrl })}>导入较小的构建目录</Button>}
    </RequestFailure>}
  </div>;
}

export function SourcesScreen({ data, reload, onImport, toast }) {
  const [selected, select] = useState('');
  const [association, setAssociation] = useState(null);
  const [query, setQuery] = useState('');
  const [working, setWorking] = useState('');
  const [result, setResult] = useState(null);
  const [problem, setProblem] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [schedule, setSchedule] = useState(null);
  const [batchAction, setBatchAction] = useState('');
  const [chosen, setChosen] = useState(() => new Set());
  const [operationId, setOperationId] = useState(null);
  useEffect(() => {
    const abort = new AbortController();
    let previousFinish;
    async function refreshSchedule() {
      try {
        const next = await api('/updates', 'GET', undefined, { signal: abort.signal });
        if (abort.signal.aborted) return;
        setSchedule(next);
        if (previousFinish !== undefined && next.finishedAt && next.finishedAt !== previousFinish) await reload();
        previousFinish = next.finishedAt || '';
      } catch {
        if (!abort.signal.aborted) setSchedule(null);
      }
    }
    void refreshSchedule();
    const timer = data.settings.updateMode !== 'manual' && !data.settings.offline
      ? setInterval(refreshSchedule, 10_000) : null;
    return () => { abort.abort(); clearInterval(timer); };
  }, [data.settings.updateMode, data.settings.updateScope, data.settings.updateInterval, data.settings.offline, reload]);
  const remote = data.sources.filter((item) => item.githubLinked);
  const updating = remote.filter((item) => item.pendingVersion);
  const source = data.sources.find((item) => item.id === selected);
  const search = query.trim().toLowerCase();
  const items = (showAll ? data.sources : remote).filter((item) => !search ||
    [item.name, item.url, item.localPath].some((value) => value?.toLowerCase().includes(search)));
  const visibleEligible = items.filter((item) => batchAction && !sourceBatchBlock(item, batchAction)).map(({ id }) => id);
  const selectedIds = remote.filter((item) => chosen.has(item.id) && !sourceBatchBlock(item, batchAction)).map(({ id }) => id);
  const allVisible = visibleEligible.every((id) => chosen.has(id));

  function selectBatchAction(action) {
    setBatchAction(action);
    setChosen(new Set());
  }

  function toggle(id) {
    setChosen((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleVisible() {
    if (allVisible) setChosen((before) => new Set([...before].filter((id) => !visibleEligible.includes(id))));
    else setChosen((before) => new Set([...before, ...visibleEligible]));
  }

  async function batch(action, ids) {
    if (working || !ids.length) return;
    setWorking(action);
    setBatchAction(action);
    setChosen(new Set(ids));
    setProblem('');
    setResult(null);
    try {
      const rows = await api('/updates', 'POST', { action, ids }, { onOperation: setOperationId });
      setResult({ action, rows });
      setChosen(new Set());
      await reload();
    } catch (error) { setProblem(error); }
    finally {
      setWorking('');
      setOperationId(null);
    }
  }
  return <div className="workspace" data-enter>
    <div className="page-heading">
      <div><h1>来源与更新</h1><p>检查已关联的 GitHub 上游，查看差异和本地快照。</p></div>
      <div className="heading-actions">
        <Button icon={batchAction ? 'close' : 'list'} variant={batchAction ? 'default' : 'primary'}
          onClick={() => selectBatchAction(batchAction ? '' : 'check')} disabled={!remote.length || Boolean(working)}>
          {batchAction ? '退出批量操作' : '批量操作'}
        </Button>
      </div>
    </div>
    {problem && <RequestFailure error={problem} />}
    <div className="metrics compact-metrics">
      <div><span>GitHub 关联</span><strong>{remote.length}</strong></div>
      <div><span>发现更新</span><strong>{updating.length}</strong></div>
      <div><span>可批量更新</span><strong>{remote.filter((item) => !sourceBatchBlock(item, 'apply')).length}</strong></div>
    </div>
    {schedule && <Notice title={schedule.running ? '正在定时检查' : schedule.scheduled
      ? (schedule.mode === 'apply' ? '定时应用更新' : '定时检查已启用') : schedule.offline ? '定时更新已暂停 · 离线模式' : '定时更新未启用'}>
      {schedule.scheduled && <span>{schedule.scope === 'all' ? '全部 GitHub 关联' : '已选来源'}
        {schedule.nextAt ? ' · 下次约 ' + time(schedule.nextAt) : ''}</span>}
      {schedule.finishedAt && <p>上次完成 {time(schedule.finishedAt)}{schedule.error ? ' · ' + schedule.error :
        ' · 检查 ' + schedule.checked + ' 项 · 更新 ' + schedule.updated + ' 项 · 失败 ' + schedule.failed + ' 项'}</p>}
    </Notice>}
    {batchAction && <SourceBatchTools action={batchAction} selectAction={selectBatchAction} selectedCount={selectedIds.length}
      visibleCount={visibleEligible.length} allVisible={allVisible && visibleEligible.length > 0} toggleVisible={toggleVisible}
      clearSelection={() => setChosen(new Set())} execute={() => batch(batchAction, selectedIds)} working={working}
      offline={data.settings.offline} operationId={operationId} />}
    {result && <SourceBatchResults result={result} sourceIds={new Set(data.sources.map(({ id }) => id))}
      open={select} retry={batch} working={working} offline={data.settings.offline} />}
    <div className="section-heading tools-heading">
      <h2>工具来源</h2>
      <div className="source-list-filters">
        <input type="search" aria-label="搜索工具来源" placeholder="搜索工具来源" value={query} onChange={(event) => setQuery(event.target.value)} />
        <label className="check-row"><input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} />显示全部来源</label>
      </div>
    </div>
    {items.length ? <div className="list-panel">
      {items.map((item) => {
        const blocked = batchAction && sourceBatchBlock(item, batchAction);
        return <div key={item.id} className="source-list-row managed-source-row">
        {batchAction ? <label className="source-batch-checkbox" title={blocked || undefined}>
          <input type="checkbox" aria-label={'选择 ' + item.name} checked={!blocked && chosen.has(item.id)}
            disabled={Boolean(blocked) || Boolean(working)} onChange={() => toggle(item.id)} />
        </label> : <span className={'source-icon ' + (item.githubLinked ? 'source-git' : '')}>
          <Icon name={item.githubLinked ? 'github' : 'folder'} size={20} />
        </span>}
        <span>
          <button type="button" className="text-button managed-source-name" onClick={() => select(item.id)}>{item.name}</button>
          <small>{[sourceName(item), item.url].filter(Boolean).join(' · ')}</small>
          {blocked && <small>{blocked}</small>}
        </span>
        <span className="monospace source-version">{item.available ? abbreviate(item.version) : ''}</span>
        <Status status={item.pendingVersion ? 'available' : item.available ? 'current' : 'queued'}
          text={item.kind === 'web' ? '网址引用' : item.pinned ? (item.available ? '已锁定' : '已锁定 · 待下载') : item.needsUpstreamAdoption ? '上游已关联' :
            item.pendingVersion ? '可更新' : item.available ? '本地可用' : '待下载'} />
        <div className="managed-source-actions">
          <Button onClick={() => select(item.id)}>查看</Button>
          {!['github','web'].includes(item.kind) && <Button onClick={() => setAssociation({ item })}>
            {item.githubLinked ? '编辑关联' : '关联 GitHub'}
          </Button>}
          {item.kind !== 'github' && item.githubLinked && <Button className="danger-text"
            onClick={() => setAssociation({ item, remove: true })}>解除关联</Button>}
        </div>
      </div>;
      })}
    </div> : <Blank icon={query.trim() ? 'search' : 'github'}
      title={query.trim() ? '没有匹配的来源' : showAll ? '还没有工具来源' : '还没有 GitHub 关联'}
      action={!query.trim() && <Button icon="plus" onClick={() => onImport({ method: 'github' })}>导入 GitHub 工具</Button>} />}
    {association && <Overlay title={association.remove ? '解除 GitHub 关联' : association.item.githubLinked ? '编辑 GitHub 关联' : '关联 GitHub'}
      subtitle={association.item.name} onClose={() => setAssociation(null)}>
      <UpstreamEditor source={association.item} changed={reload} toast={toast} remove={association.remove} onClose={() => setAssociation(null)} />
    </Overlay>}
    {source && <Overlay drawer title={source.name} subtitle={sourceName(source)} onClose={() => select('')}>
      <dl className="meta-list">
        {source.available && <div><dt>库内版本</dt><dd className="monospace">{source.version || '待解析'}</dd></div>}
        <div><dt>获取来源</dt><dd>{sourceName(source)}</dd></div>
        {source.url && <div><dt>{source.kind === 'web' ? '项目网址' : 'GitHub 地址'}</dt><dd><a href={source.url} target="_blank" rel="noreferrer">{source.url}</a></dd></div>}
        {source.localPath && <div><dt>本地来源</dt><dd>{source.localPath}</dd></div>}
      </dl>
      {!['github','web'].includes(source.kind) && <UpstreamEditor key={source.id} source={source} changed={reload} toast={toast} />}
      {source.githubLinked && <SourceControls key={source.id + ':' + source.url} source={source} changed={reload} offline={data.settings.offline} toast={toast} onImport={onImport} />}
    </Overlay>}
  </div>;
}
