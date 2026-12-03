import React, { useEffect, useRef, useState } from 'react';
import { Blank, Button, Field, Icon, Notice, Overlay, PurposeChooser, Segments, Status, Switch, TypeArt, TypeSelector } from './components.jsx';
import { api, bytes, coverFile, encoded, parseJson, previewURL, sourceName, time } from './api.js';
import { TYPES, typeLabel, purposeLabel } from '../shared/catalog.mjs';
import { COMPATIBILITY_LABELS, compatibilityFor } from '../shared/compatibility.mjs';
import { SourceControls, UpstreamEditor } from './sources.jsx';
import { NativeSkillShare } from './codex-share.jsx';
import { RunnerSettings } from './runner.jsx';
import { assetSubtype, assetSubtypeOptions, subtypeLabel, subtypeTags } from '../shared/asset-subtypes.mjs';
import { FileTextSurface } from './file-editor.jsx';
import { RequestFailure } from './request-failure.jsx';
import { UsagePanel } from './usage.jsx';
import { ToolComponents } from './tool-components.jsx';
import { InstallationPanel } from './install-location.jsx';
import './tool-installation.css';
import { AssetRelationsPanel } from './asset-relations.jsx';

import './asset-workbench.css';

const tabs = [
  { id: 'overview', label: '总览', icon: 'layout' }, { id: 'files', label: '文件', icon: 'files' },
  { id: 'run', label: '执行与依赖', icon: 'terminal' },
];

function formFor(asset) {
  return { name: asset.name, description: asset.description, type: asset.type, subtype: assetSubtype(asset) || undefined,
    subtypeTags: asset.subtypeTags || [], purposes: asset.purposes, scopes: asset.scopes, revision: asset.revision };
}

function AssetDocumentation({ asset, onFile }) {
  const [open, setOpen] = useState(false);
  const [doc, setDoc] = useState(null);
  const [problem, setProblem] = useState(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const base = '/assets/' + encoded(asset.id);
    setDoc(null);
    setProblem(null);
    async function load() {
      const readme = /(?:^|\/)readme(?:[._-][\w-]+)?\.(?:md|txt|rst)$/i;
      const files = readme.test(asset.file || '') ? [{ path: asset.file }] :
        (await api(base + '/files', 'GET', undefined, { signal: controller.signal }))
          .filter(({ path }) => readme.test(path)).sort((a, b) => a.path.length - b.path.length);
      const path = files[0]?.path;
      if (!path) return { path: '', text: '' };
      const file = await api(base + '/text?path=' + encoded(path), 'GET', undefined, { signal: controller.signal });
      const text = String(file.content || '').replace(/^\s*(?:\[?!)\[[^\n]*$/gm, '')
        .replace(/<[^>]+>/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/^ {0,3}#{1,6}\s+/gm, '').trim();
      return { path, text: text.length > 1200 ? text.slice(0, 1200).trimEnd() + '…' : text };
    }
    load().then((value) => { if (!controller.signal.aborted) setDoc(value); })
      .catch((error) => { if (!controller.signal.aborted) setProblem(error); });
    return () => controller.abort();
  }, [open, asset.id, asset.file, asset.revision]);
  return <details className="asset-readme" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>库内使用说明</summary>
    {open && (problem ? <RequestFailure error={problem} /> :
      !doc ? <small role="status">正在查找 README…</small> :
      !doc.path ? <small>当前工具包没有 README。</small> :
      <><p className="asset-readme-excerpt">{doc.text || 'README 已在工具文件中。'}</p>
        <Button icon="file" onClick={() => onFile(doc.path)}>打开完整说明</Button></>)}
  </details>;
}

function Metadata({ asset, targets, onChange, onFile, mutating, initialEditing, topSource, members }) {
  const [editing, setEditing] = useState(initialEditing);
  const editingFocus = useRef(null);
  const previousMode = useRef(false);
  useEffect(() => {
    if (editing || previousMode.current) editingFocus.current?.focus();
    previousMode.current = editing;
  }, [editing]);
  const [form, setForm] = useState(() => formFor(asset));
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [failedCover, setFailedCover] = useState('');
  const patch = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  const cover = coverFile(asset);
  const image = cover ? previewURL(asset, cover) : '';
  const authorized = asset.scopes === null ? '所有已接入的软件' :
    asset.scopes.map((id) => targets.find((target) => target.id === id)?.name || id).join('、') || '仅本地工作台';
  const compatibility = compatibilityFor(asset);
  const runLabel = { builtin: '内置工具', cli: '本地 CLI', http: 'HTTP API', mcp: 'MCP 工具' }[asset.runner?.kind] || '作为资产读取';

  function edit() {
    setForm(formFor(asset));
    setTag('');
    setProblem('');
    setEditing(true);
  }

  async function action(payload, finish = false) {
    setBusy(true);
    setProblem('');
    try {
      await onChange(payload);
      if (finish) setEditing(false);
    } catch (error) {
      setProblem(error.message);
    } finally {
      setBusy(false);
    }
  }

  if (!editing) return <div className="asset-overview">
    {image && failedCover !== image && <button type="button" className="overview-image" aria-label="查看封面文件" title="查看封面文件" onClick={() => onFile(cover)}>
      <img src={image} alt={asset.name} onError={() => setFailedCover(image)} />
      <span aria-hidden="true"><Icon name="maximize" size={15} /></span>
    </button>}
    <section className="overview-description">
      <div className="pane-title"><h3>功能与用途</h3><Button ref={editingFocus} icon="pencil" onClick={edit} disabled={mutating}>编辑详情</Button></div>
      {asset.description && <p className="asset-purpose-text">{asset.description}</p>}
      <div className="read-tags" aria-label="所属用途分类">
        {asset.purposes.length ? asset.purposes.map((key) => <span key={key}><Icon name="layers" size={13} />{purposeLabel(key)}</span>)
          : <span className="purpose-unassigned">待归类</span>}
      </div>
      {asset.available && <AssetDocumentation asset={asset} onFile={onFile} />}
    </section>
    {members}
    {topSource}
    <dl className="overview-facts">
      {asset.available && asset.file && <div><dt><Icon name="file" size={15} />主文件</dt>
        <dd><button type="button" className="fact-file" onClick={() => onFile(asset.file)}>{asset.file}<Icon name="arrow" size={13} /></button></dd></div>}
      <div><dt><Icon name="terminal" size={15} />使用方式</dt><dd>{runLabel}</dd></div>
      {assetSubtype(asset) && <div><dt><Icon name="list" size={15} />配置分类</dt><dd>{subtypeTags(asset).map(subtypeLabel).filter(Boolean).join(' · ')}</dd></div>}
      <div><dt><Icon name="shield" size={15} />授权范围</dt><dd>{authorized}</dd></div>
    </dl>
    <section className="compatibility-detail" aria-label="宿主兼容性">
      <h3>宿主兼容性</h3>
      <p><strong>{COMPATIBILITY_LABELS[compatibility.kind]}</strong>{compatibility.hosts.length > 0 && ' · ' + compatibility.hosts.join('、')}</p>
      <p>{compatibility.detail || '可参考原始项目文档确认安装方式和运行要求。'}</p>
      {compatibility.evidence && <a href={compatibility.evidence} target="_blank" rel="noreferrer">核对依据 <Icon name="arrow" size={13} /></a>}
    </section>
    <div className="setting-row availability"><div><strong>启用工具</strong>
      <p>{asset.enabled ? '已对授权范围开放。' : '已暂停流程执行。'}</p></div>
      <Switch checked={asset.enabled} label="启用工具" onChange={(enabled) => action({ enabled })} disabled={busy || mutating} /></div>
    {asset.type === 'skill' && <NativeSkillShare asset={asset} />}
    {asset.type === 'skill' && asset.enabled && asset.available && !asset.readonly && <NativeInstall asset={asset} />}
    {problem && <Notice variant="error">{problem}</Notice>}
  </div>;

  return <div className="form-stack metadata-editor">
    <div className="pane-title"><h3>编辑工具详情</h3><Button onClick={() => setEditing(false)} disabled={busy}>取消编辑</Button></div>
    <div className="form-grid">
      <Field label="工具名称"><input ref={editingFocus} value={form.name} onChange={(event) => patch('name', event.target.value)} /></Field>
      <Field label="类型"><TypeSelector aria-label="类型" value={form.type} onChange={(type) =>
        setForm((before) => ({ ...before, type, subtypeTags: [], subtype: assetSubtypeOptions(type)[0]?.value }))} /></Field>
      {!!assetSubtypeOptions(form.type).length && <Field label="配置分类">
        <select value={form.subtype} onChange={(event) => {
          const subtype = event.target.value;
          setForm((before) => ({ ...before, subtype, ...(subtype === 'memory' && before.subtype !== 'memory' ? { scopes: [] } : {}) }));
        }}>
          {assetSubtypeOptions(form.type).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>}
    </div>
    {assetSubtypeOptions(form.type).length > 1 && <div className="field"><span>附加分类标签</span><div className="wrap-actions">
      {assetSubtypeOptions(form.type).filter((row) => row.value !== form.subtype).map(({ value, label }) =>
        <label className="check-row" key={value}><input type="checkbox" checked={form.subtypeTags.includes(value)}
          onChange={(event) => setForm((before) => ({ ...before, subtypeTags: event.target.checked ?
            [...before.subtypeTags, value] : before.subtypeTags.filter((tag) => tag !== value),
            ...(event.target.checked && value === 'memory' ? { scopes: [] } : {}) }))} />{label}</label>)}
    </div></div>}
    <Field label="用途简介"><textarea rows={3} value={form.description} onChange={(event) => patch('description', event.target.value)} /></Field>
    <div className="field purpose-editor" role="group" aria-label="编辑用途分类">
      <span>用途分类 <small>{form.purposes.length} 项已选</small></span>
      <PurposeChooser values={form.purposes} onChange={(value) => patch('purposes', value)} />
      <div className="inline-form">
        <input aria-label="自定义用途" placeholder="添加自定义用途" value={tag} onChange={(event) => setTag(event.target.value)} />
        <Button icon="plus" disabled={!tag.trim()} onClick={() => { patch('purposes', [...new Set([...form.purposes, tag.trim()])]); setTag(''); }}>添加</Button>
      </div>
      <div className="tag-editor">{form.purposes.filter((key) => purposeLabel(key) === key).map((key) => <button key={key} type="button"
        aria-pressed="true" onClick={() => patch('purposes', form.purposes.filter((value) => value !== key))}>{key}<Icon name="close" size={13} /></button>)}</div>
    </div>
    <div className="field"><span>允许使用的软件</span>
      <label className="check-row"><input type="checkbox" checked={form.scopes === null}
        onChange={(event) => patch('scopes', event.target.checked ? null : [])} />所有已接入的软件</label>
      {form.scopes !== null && <>
        {!targets.length && <small>可在「软件接入」连接本机软件。</small>}
        {targets.map((item) => <label className="check-row" key={item.id}><input type="checkbox" checked={form.scopes.includes(item.id)}
          onChange={(event) => patch('scopes', event.target.checked ? [...form.scopes, item.id] : form.scopes.filter((id) => id !== item.id))} />{item.name}</label>)}
      </>}
    </div>
    {problem && <Notice variant="error">{problem}</Notice>}
    <div className="align-end"><Button variant="primary" icon="save" busy={busy} onClick={() => action(form, true)}>保存详情</Button></div>
  </div>;
}

function FileBrowser({ asset, refresh, toast, onImportFlow, onUpdate, path, select, active, onBusy, onDraftsChange }) {
  const [files, setFiles] = useState([]);
  const selected = path || asset.file || '';
  const [snapshot, setCurrent] = useState(null);
  const current = snapshot?.path === selected ? snapshot : null;
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState(() => new Map());
  const draft = drafts.get(selected);
  const dirty = Boolean(draft && draft.text !== draft.original);
  const draftCount = [...drafts.values()].filter((item) => item.text !== item.original).length;
  const preview = useRef(null);
  const returnToPreview = useRef('');
  useEffect(() => { onDraftsChange(draftCount); }, [draftCount, onDraftsChange]);
  useEffect(() => {
    if (!active || draft || !preview.current || returnToPreview.current !== selected) return;
    returnToPreview.current = '';
    preview.current.focus({ preventScroll: true });
  }, [active, current, draft, selected]);
  function changeDraft(value) {
    setDrafts((before) => {
      const next = new Map(before);
      if (value) next.set(selected, value);
      else next.delete(selected);
      return next;
    });
  }
  const [working, setWorking] = useState(false);
  const base = '/assets/' + encoded(asset.id);
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    api(base + '/files', 'GET', undefined, { signal: abort.signal }).then((items) => {
      if (abort.signal.aborted) return;
      setFiles(items);
      select((previous) => items.some((item) => item.path === (previous || asset.file)) ? (previous || asset.file) : items[0]?.path || '');
    }).catch((error) => { if (error.name !== 'AbortError') setError(error.message); });
    return () => abort.abort();
  }, [asset.id, asset.revision]);
  const file = files.find((entry) => entry.path === selected);
  useEffect(() => {
    setCurrent(null);
    if (!file || file.kind !== 'text') return;
    const abort = new AbortController();
    setError('');
    api(base + '/text?path=' + encoded(file.path), 'GET', undefined, { signal: abort.signal }).then((value) => {
      if (!abort.signal.aborted) setCurrent({ ...value, path: file.path, revision: asset.revision });
    }).catch((error) => { if (error.name !== 'AbortError') setError(error.message); });
    return () => abort.abort();
  }, [asset.revision, file?.path]);
  async function command(action) {
    if (working || (action === 'save' && (!dirty || !current))) return;
    setError('');
    setWorking(true);
    const updatesAsset = ['save', 'main', 'cover'].includes(action);
    if (updatesAsset) onBusy(true);
    try {
      if (action === 'save') {
        const revision = current?.content === draft.original ? current.revision : draft.revision;
        await refresh(await api(base + '/text', 'PUT', { path: selected, content: draft.text, revision }));
        returnToPreview.current = selected;
        changeDraft(null);
        toast('已保存为本地修改');
      } else if (action === 'main' || action === 'cover') {
        await onUpdate({ [action === 'main' ? 'file' : 'cover']: selected });
      } else if (action === 'import-flow') {
        const graph = parseJson(current?.content || '', '文件不是 AgentTB 流程 JSON');
        await onImportFlow(graph);
      } else {
        await api(base + '/open', 'POST', { path: selected, folder: action === 'folder' });
        toast(action === 'folder' ? '已打开文件夹' : '已交给系统查看');
      }
    } catch (error) {
      setError(error.code === 'revision_conflict' ? '库内文件已有更新，编辑中的内容已保留。' : error.message);
      if (error.code === 'revision_conflict') await refresh().catch(() => {});
    } finally {
      setWorking(false);
      if (updatesAsset) onBusy(false);
    }
  }
  if (asset.localRemoval?.recoverable && !asset.available && !drafts.size) return <Notice title="本地文件已移到回收区">可在回收区恢复。</Notice>;
  if (!asset.available && !files.length && !drafts.size) return asset.missing ?
    <Notice title="主文件不在当前来源中">可查看来源版本，或重新导入该文件。</Notice> :
    <Notice title="还未下载文件">前往「总览」中的来源与版本下载工具。</Notice>;
  return <div className="form-stack file-workbench">
    <Field label="文件">
      <select value={selected} disabled={working} onChange={(event) => select(event.target.value)}>
        {!files.length && <option value="">没有可预览的文件</option>}
        {files.map((file) => {
          const unsaved = drafts.get(file.path);
          return <option value={file.path} key={file.path}>
            {file.path}{unsaved && unsaved.text !== unsaved.original ? ' · 未保存' : file.edited ? ' · 已微调' : ''}</option>;
        })}
        {[...drafts.keys()].filter((key) => !files.some((file) => file.path === key)).map((key) =>
          <option key={key} value={key}>{key} · 原文件缺失</option>)}
      </select>
    </Field>
    <div className="file-tools">
      <Button icon="folder-open" disabled={!files.length} onClick={() => command('folder')}>打开文件夹</Button>
      <Button icon="external" disabled={!file} onClick={() => command('open')}>系统查看</Button>
      {!draft && file?.kind === 'text' && <Button icon="pencil" onClick={() => {
        changeDraft({ revision: current.revision, original: current.content, text: current.content });
      }} disabled={!current || working || asset.source.mode === 'link' || asset.readonly}>编辑文件</Button>}
      {file && file.path !== asset.file && <Button icon="check" onClick={() => command('main')} disabled={working}>设为主文件</Button>}
      {file?.kind === 'image' && file.path !== asset.cover && <Button icon="image" onClick={() => command('cover')} disabled={working}>设为封面</Button>}
      {file && <span>{bytes(file.size)}</span>}
    </div>
    {error && <Notice variant="error">{error}</Notice>}
    {(draft || (file?.kind === 'text' && current)) && <>
      {draft && !file && <Notice>当前来源已找不到此文件。可从编辑区复制草稿内容。</Notice>}
      {draft && current && current.content !== draft.original && <details className="file-conflict">
        <summary>查看库内的新内容</summary><pre className="code-block">{current.content}</pre>
        <Button onClick={() => changeDraft({ ...draft, revision: current.revision, original: current.content })}>以此版本继续编辑</Button>
      </details>}
      <FileTextSurface key={selected} path={selected} content={draft?.text ?? current?.content ?? ''}
        editing={Boolean(draft)} dirty={dirty} busy={working} canSave={dirty && Boolean(current)} previewRef={preview}
        onChange={(value) => changeDraft({ ...draft, text: value })} onSave={() => command('save')}
        onCancel={() => { returnToPreview.current = selected; changeDraft(null); }}
        onCopied={() => toast('已复制文件内容')} onError={setError} />
      {!draft && asset.type === 'workflow' && <div className="align-end">
        <Button icon="workflow" disabled={draftCount > 0} title={draftCount ? '先保存其他文件的修改' : undefined}
          onClick={() => command('import-flow')} busy={working}>导入为工作流</Button>
      </div>}
    </>}
    {file?.kind === 'image' && <img className="inline-preview" src={previewURL(asset, selected)} alt={file.path} />}
    {active && file?.kind === 'video' && <video className="inline-preview" src={previewURL(asset, selected)} controls preload="metadata" />}
    {active && file?.kind === 'audio' && <audio className="audio-preview" src={previewURL(asset, selected)} controls preload="metadata" />}
    {['pdf', 'binary'].includes(file?.kind) && <a className="button button-default" href={previewURL(asset, selected, true)} download>
      <Icon name="download" size={16} />取出文件</a>}
  </div>;
}

function NativeInstall({ asset }) {
  const [open, setOpen] = useState(false);
  const [hosts, setHosts] = useState(null);
  const [selected, select] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api('/software', 'GET', undefined, { signal: controller.signal }).then(setHosts)
      .catch((problem) => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [open]);

  const eligible = hosts?.filter((host) => host.canInstall && host.autoShare === undefined &&
    (asset.scopes === null || asset.scopes.includes(host.clientId)));
  async function install() {
    setBusy(true);
    setError('');
    setResult(null);
    try { setResult(await api('/assets/' + encoded(asset.id) + '/install', 'POST', { host: selected })); }
    catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }
  return <details className="native-install" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>安装独立副本到其他软件</summary>
    {open && <div className="form-stack">
      {eligible?.length > 0 ? <>
        <p className="muted-small">安装后，副本在所选软件的 Skills 目录中由该软件管理。</p>
        <div className="inline-form">
          <select aria-label="安装到软件" value={selected} disabled={busy} onChange={(event) => select(event.target.value)}>
            <option value="">选择软件</option>
            {eligible.map((host) => <option key={host.id} value={host.id}>{host.name}</option>)}
          </select>
          <Button icon="download" onClick={install} busy={busy} disabled={!eligible.some((host) => host.id === selected)}>安装</Button>
        </div>
      </> : hosts && <p className="muted-small">先接入本机软件，并在工具详情中开放使用权限。</p>}
      {error && <Notice variant="error">{error}</Notice>}
      {result && <Notice>{result.status === 'existing' ? '软件中已有同一份 Skill' : '已安装到软件'} · {result.name}</Notice>}
    </div>}
  </details>;
}

function ToolCalls({ id, active, revision }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  async function load() {
    setError('');
    try {
      setItems(await api('/events?limit=80&asset=' + encoded(id)));
    } catch (problem) { setError(problem.message); }
  }
  useEffect(() => { if (active) void load(); }, [id, active, revision]);
  return <div className="form-stack">
    <div className="pane-title"><h3>调用记录</h3><Button icon="refresh" onClick={load}>刷新</Button></div>
    {error && <Notice variant="error">{error}</Notice>}
    {items?.length === 0 && <Blank icon="history" title="暂无记录" description="这项工具经过 AgentTB 执行后可在此查看。" />}
    {items?.map((item) => <div className="inline-result" key={item.seq}>
      <div><strong>{item.actor}</strong><small>{time(item.time)}{typeof item.duration === 'number' && ' · ' + item.duration + ' ms'} · {({ read_asset: '读取资产', native_install: '原生安装' })[item.action] || '执行工具'}</small>
        {item.error && <small className="danger-text">{item.error}</small>}</div>
      <Status status={item.status} />
    </div>)}
  </div>;
}

function SourceOverview({ asset, offline, reload, toast, onImport, active }) {
  const source = asset.source;
  const installed = asset.available && source.acquisition?.status === 'acquired';
  const pending = !asset.available && source.githubLinked && !asset.localRemoval?.recoverable;
  const origins = asset.origins || [];
  const locations = origins.filter((origin) => origin.mode !== 'record' && origin.host !== 'feishu' && origin.hostId !== 'feishu');
  const leads = origins.filter((origin) => !locations.includes(origin));
  return <section className="form-stack asset-detail-section" aria-label="来源与版本">
    <h3>{source.kind === 'web' ? '项目引用' : pending ? '下载与上游' : '来源与版本'}</h3>
    {asset.localRemoval?.recoverable && <Notice title={asset.available ? '此前的文件保存在回收区' : '本地文件已移到回收区'}>
      可在回收区恢复原文件，工作流仍引用同一工具条目。
    </Notice>}
    <dl className="meta-list">
      <div><dt>{pending ? '下载状态' : '获取来源'}</dt><dd>{pending ? <strong className="asset-pending-state">{asset.locationCount?'上游文件未缓存到库内':'待下载 · GitHub'}</strong> : sourceName(source)}</dd></div>
      {installed && source.version && <div><dt>库内版本</dt><dd className="monospace">{source.version}</dd></div>}
      {pending && source.lockedVersion && <div><dt>锁定的上游版本</dt><dd className="monospace">{source.lockedVersion}</dd></div>}
      {asset.id && <div><dt>分类目录</dt><dd><Button icon="folder" onClick={async () => {
        try { await api('/directory?item='+encoded('asset-'+asset.id),'POST',{}); } catch(e) { toast(e.message,'error'); }
      }}>打开命名文件夹</Button></dd></div>}
      {installed && asset.installationPath && <div><dt>库内文件位置</dt><dd className="monospace">{asset.installationPath}</dd></div>}
      {installed && <div><dt>条目修订</dt><dd>r{asset.revision}{asset.localEdits ? ' · ' + asset.localEdits + ' 项本地修改' : ''}</dd></div>}
      {source.localPath && <div><dt>原始位置</dt><dd className="monospace">{source.localPath}</dd></div>}
      {source.acquisition?.url && source.acquisition.url !== source.url && <div><dt>获取地址</dt><dd>
        <a href={source.acquisition.url} target="_blank" rel="noreferrer">{source.acquisition.url}</a></dd></div>}
      {source.url && <div><dt>{source.kind === 'web' ? '项目网址' : 'GitHub 上游'}</dt><dd><a href={source.url} target="_blank" rel="noreferrer">{source.url}<Icon name="arrow" size={13} /></a></dd></div>}
    </dl>
    {!!locations.length && <div className="native-origins">
      {locations.map((origin) => <div key={origin.key} className="native-origin">
        <strong>{origin.hostName}</strong>
        <small>{[origin.scope, origin.version, origin.system ? '系统自带' : '',
          origin.enabled === false ? '已停用' : origin.enabled === true ? '已启用' : '',
          origin.trigger, origin.mode === 'metadata' ? '从宿主读取的配置摘要' : ''].filter(Boolean).join(' · ')}</small>
        {origin.path && <code>{origin.path}</code>}
        {!!origin.components?.length && <p>{origin.components.map((item) => typeLabel(item.type) + ' · ' + item.name).join('、')}</p>}
      </div>)}
    </div>}
    {(leads.length > 0 || source.kind === 'feishu') && <details className="asset-discovery-notes">
      <summary>发现线索</summary>
      {leads.length ? leads.map((origin) => <p key={origin.key}>{[origin.hostName || '飞书清单', origin.scope].filter(Boolean).join(' · ')}</p>)
        : <p>飞书清单</p>}
    </details>}
    {source.kind !== 'github' && source.kind !== 'web' && <UpstreamEditor key={source.id} source={source} changed={reload} toast={toast} />}
    {source.githubLinked && <SourceControls key={source.url} source={source} installed={installed} active={active}
      changed={reload} offline={offline} toast={toast} onImport={onImport} />}
  </section>;
}

export function AssetDrawer({ id, initial, initialMode = 'view', data, onClose, onRefresh, onImport, onChooseFlow, onImportFlow, onRelatedAsset, onRelatedFlow, onRelatedProject, toast }) {
  const [asset, setAsset] = useState(initial);
  const [tab, setTab] = useState('overview');
  const [callRevision, setCallRevision] = useState(0);
  const [visited, setVisited] = useState({ overview: true });
  function selectTab(next) {
    setTab(next);
    setVisited((value) => value[next] ? value : { ...value, [next]: true });
  }
  const [requestedFile, setRequestedFile] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draftCount, setDraftCount] = useState(0);
  const [discardAction, setDiscardAction] = useState(null);

  function afterDrafts(action) {
    if (draftCount) setDiscardAction(() => action);
    else action();
  }
  function close() { afterDrafts(onClose); }
  useEffect(() => {
    const abort = new AbortController();
    api('/assets/' + encoded(id), 'GET', undefined, { signal: abort.signal }).then((value) => setAsset((current) => current && current.revision > value.revision ? current : value))
      .catch((error) => { if (error.name !== 'AbortError') setError(error); });
    return () => abort.abort();
  }, [id]);
  async function reload(value) {
    if (value) setAsset(value);
    else setAsset(await api('/assets/' + encoded(id)));
    await onRefresh();
  }
  async function update(fields) {
    try {
      const changed = await api('/assets/' + encoded(id), 'PATCH', { revision: asset.revision, ...fields });
      await reload(changed);
      toast('已保存工具设置');
      return changed;
    } catch (problem) {
      if (problem.code === 'revision_conflict') await reload();
      throw problem;
    }
  }

  const provided = asset ? data.assets.filter((row) => row.usage?.providers.some((p) => p.id === asset.id)) : [];
  const members = provided.length > 0 && <details className="provider-members" open={provided.length <= 5 || undefined}>
    <summary><h3>此工具提供的条目</h3> · {provided.length}</summary>
    <ul className="relation-providers">{provided.map((row) => <li key={row.id}>
      <button type="button" className="text-button" onClick={() => afterDrafts(() => onRelatedAsset?.(row.id))}>{row.name}<Icon name="chevron" size={13} /></button>
      <small>{typeLabel(row.type)} · {row.usage.mode === 'dependent' ? '随父项使用' : '另有独立入口'}</small></li>)}</ul>
  </details>;
  const showDownloadFirst = asset && !asset.available && !asset.locationCount && asset.source.githubLinked && !asset.localRemoval?.recoverable;
  const sourcePanel = asset && <SourceOverview asset={asset} offline={data.settings.offline} reload={reload}
    toast={toast} onImport={onImport} active={tab === 'overview'} />;

  return <><Overlay drawer resizable className="asset-inspector" title={asset?.name || '工具详情'} subtitle={asset ? (asset.customShelfLabel || typeLabel(asset.type)) + ' · ' + sourceName(asset.source) : ''}
    icon={asset ? <span className={'detail-mark tone-' + (TYPES[asset.type]?.tone || 'teal')}><TypeArt type={asset.type} size={54} /></span> : null} onClose={close} busy={busy}
    footer={asset && <>{draftCount > 0 && <span className="asset-footer-drafts">{draftCount} 个文件未保存</span>}

      <Button onClick={close} disabled={busy}>关闭</Button>
      <Button variant="primary" icon="workflow" onClick={() => afterDrafts(() => onChooseFlow(asset))} disabled={busy || !asset.enabled || !asset.available}>加入工作流</Button></>}>
    {error && <RequestFailure error={error} />}
    {!asset && !error && <div className="loading-inline"><Icon name="loading" className="spin" />正在读取工具详情</div>}
    {asset && <>
      <Segments tabs={tabs} value={tab} label="工具详情页面" onChange={selectTab} />
      <div className="tab-content">
        <div hidden={tab !== 'overview'}>
          {asset.authoring && asset.runner && !asset.trusted && <Notice title="Agent 脚本待授权">
            <p>由 {asset.authoring.by} 提交。确认代码后可在执行设置中授权。</p>
            <div className="wrap-actions">
              <Button icon="code" onClick={() => { setRequestedFile(asset.runner.entry || asset.file); selectTab('files'); }}>查看代码</Button>
              <Button icon="terminal" onClick={() => selectTab('run')}>打开执行设置</Button>
            </div>
          </Notice>}
          <Metadata asset={asset} initialEditing={initialMode === 'edit'} targets={data.harnesses.filter((item) =>
            item.id.startsWith('app_') || item.kind === 'workflow-author' || asset.scopes?.includes(item.id))}
            onChange={update} mutating={busy} members={members} topSource={showDownloadFirst ? sourcePanel : null}
            onFile={(path) => { setRequestedFile(path); selectTab('files'); }} />
          <InstallationPanel key={'place-'+asset.id} asset={asset} onRefresh={()=>reload()} onSave={update} initialOpen={asset.type==='library' || asset.type==='engine'}/>
          <ToolComponents key={'components-'+asset.id} parent={asset} assets={data.assets} onEdit={update}
            onReload={()=>reload()} openAsset={id=>afterDrafts(()=>onRelatedAsset?.(id))}/>
          <UsagePanel asset={asset} data={data} onSave={update}
            onProvider={(p) => afterDrafts(() => p.kind === 'flow' ? onRelatedFlow?.(p.id.slice(5)) : onRelatedAsset?.(p.id))} />
          <AssetRelationsPanel asset={asset} active={tab === 'overview'} onOpenProject={(id) => afterDrafts(() => onRelatedProject?.(id))} onOpenFiles={() => selectTab('files')}
            onOpenAsset={onRelatedAsset && ((id) => afterDrafts(() => onRelatedAsset(id)))}
            onOpenFlow={onRelatedFlow && ((id) => afterDrafts(() => onRelatedFlow(id)))} />
          {!showDownloadFirst && sourcePanel}
        </div>
        {visited.files && <div hidden={tab !== 'files'}><FileBrowser asset={asset} path={requestedFile} select={setRequestedFile} active={tab === 'files'}
          refresh={reload} toast={toast} onImportFlow={onImportFlow} onUpdate={update} onBusy={setBusy} onDraftsChange={setDraftCount} /></div>}
        {visited.run && <div hidden={tab !== 'run'}>
          {showDownloadFirst && !asset.runner ? <Notice title="文件待下载">下载后可检查文件并配置执行入口。</Notice> :
            <RunnerSettings key={asset.authoring ? asset.revision : asset.id} asset={asset} assets={data.assets}
              onSave={update} toast={toast} onAddDependency={onImport} onExecuted={() => setCallRevision((value) => value + 1)} />}
          <section className="asset-detail-section" aria-label="调用记录">
            <ToolCalls id={asset.id} active={tab === 'run'} revision={callRevision} />
          </section>
        </div>}
      </div>
    </>}
  </Overlay>

  {discardAction && <Overlay title="处理未保存的修改" onClose={() => setDiscardAction(null)}
    footer={<><Button onClick={() => { discardAction(); setDiscardAction(null); }}>放弃修改并继续</Button>
      <Button variant="primary" onClick={() => setDiscardAction(null)}>返回编辑</Button></>}>
    <p>还有 {draftCount} 个文件的修改需要保存。</p>
  </Overlay>}
  </>;
}
