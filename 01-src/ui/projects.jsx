import React, { useCallback, useEffect, useState } from 'react';
import { api, encoded } from './api.js';
import { Blank, Button, Field, Icon, IconButton, Overlay, TypeSelector } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';
import { useTaxonomy } from './taxonomy.jsx';
import { typeLabel } from '../shared/catalog.mjs';

const kinds = ['模型','程序','代码库','Skill','MCP','插件','数据集','创作资产'];
const kindType = { 模型:'model', 程序:'engine', 代码库:'library', Skill:'skill', MCP:'mcp', 插件:'plugin', 数据集:'dataset', 创作资产:'media' };
const base = '/projects';
const byName = (a,b) => a.localeCompare(b, 'zh-CN', { numeric: true });
const split = (text, pattern) => [...new Set(text.split(pattern).map((v) => v.trim()).filter(Boolean))];
const empty = { name:'', url:'', links:[], kind:'', description:'', tags:[], notes:'', assetIds:[] };

function ExternalLink({ url, compact = false }) {
  const parsed = new URL(url);
  return <a className="project-url" href={url} target="_blank" rel="noreferrer" title={url} onClick={(e) => e.stopPropagation()}>
    <span>{compact ? parsed.pathname.replace(/^\/+|\/+$/g, '') || parsed.hostname : url}</span><Icon name="external" size={13} /></a>;
}

function ProjectEditor({ project, assets, onClose, onSaved, onReload }) {
  const [form, setForm] = useState(() => ({ ...project, links: project.links.join('\n'), tags: project.tags.join('、') }));
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const patch = (key,value) => setForm((old) => ({ ...old, [key]: value }));
  const matching = assets.filter((asset) => [asset.name, typeLabel(asset.type)].some((v) => v.toLowerCase().includes(search.toLowerCase())));
  const unavailable = form.assetIds.filter((id) => !assets.some((a) => a.id === id));
  function toggle(id) { setForm((old) => ({ ...old, assetIds: old.assetIds.includes(id) ? old.assetIds.filter((v) => v !== id) : [...old.assetIds,id] })); }
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const next = await api(project.id ? base + '/' + encoded(project.id) : base, project.id ? 'PATCH' : 'POST',
        { ...form, links:split(form.links,/\r?\n/), tags:split(form.tags,/[、,，\n]/) });
      await onSaved(next, project.id ? '已保存项目资料' : '已收藏项目');
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  }
  return <Overlay drawer resizable className="project-drawer" title={project.id ? project.name : '收藏开源项目'} onClose={onClose} busy={busy}
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button><Button type="submit" form="project-fields" variant="primary" icon="save" busy={busy}>保存收藏</Button></>}>
    <form id="project-fields" className="form-stack project-fields" onSubmit={submit}>
      <Field label="项目网址"><input type="url" autoFocus required placeholder="https://" value={form.url} onChange={(e) => patch('url',e.target.value)} /></Field>
      {project.id && <div className="project-open-links">{[project.url,...project.links].map((url) => <ExternalLink key={url} url={url} />)}</div>}
      <div className="form-grid">
        <Field label="项目名称"><input maxLength={140} placeholder="可从网址取得名称" value={form.name} onChange={(e) => patch('name',e.target.value)} /></Field>
        <Field label="项目类型"><input list="project-kinds" maxLength={60} value={form.kind} onChange={(e) => patch('kind',e.target.value)} placeholder="选择或输入类型" />
          <datalist id="project-kinds">{kinds.map((kind) => <option key={kind} value={kind} />)}</datalist></Field>
      </div>
      <Field label="功能简述"><textarea rows="2" value={form.description} onChange={(e) => patch('description',e.target.value)} /></Field>
      <Field label="用途标签"><input placeholder="多个标签用逗号分开" value={form.tags} onChange={(e) => patch('tags',e.target.value)} /></Field>
      <Field label="补充网址"><textarea rows="2" placeholder="模型页、源码仓库或官网，每行一个网址" value={form.links} onChange={(e) => patch('links',e.target.value)} /></Field>
      <Field label="个人备注"><textarea rows="3" value={form.notes} onChange={(e) => patch('notes',e.target.value)} /></Field>
      <details className="usage-picker"><summary>关联已有工具 · {form.assetIds.length} 项</summary>
        <input value={search} placeholder="搜索工具名称或类型" aria-label="查找关联工具" onChange={(e) => setSearch(e.target.value)} />
        <div className="resource-picker-list">{matching.map((asset) => <label className="check-row" key={asset.id}>
          <input type="checkbox" checked={form.assetIds.includes(asset.id)} onChange={() => toggle(asset.id)} />{asset.name}<small>{typeLabel(asset.type)}</small></label>)}
          {unavailable.map((id) => <label className="check-row" key={id}><input type="checkbox" checked onChange={() => toggle(id)} />已回收或不可用 · {id}</label>)}
          {!matching.length && !unavailable.length && <small>没有匹配的工具</small>}</div>
      </details>
      {error && <RequestFailure error={error} onRetry={error.code === 'revision_conflict' ? onReload : undefined} />}
    </form>
  </Overlay>;
}

function RegisterProject({ project, onClose, onSaved }) {
  const [url,setUrl] = useState(project.url);
  const [type,setType] = useState(kindType[project.kind] || 'library');
  const {groups,byId} = useTaxonomy();
  const selected = byId[type]?.custom ? byId[type] : null;
  const customOptions = groups.flatMap((g) => g.shelves.filter((s) => s.custom && !s.archived && !s.entity)
    .map((s) => ({value:s.id,label:g.label + ' / ' + s.label})));
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(null);
  async function save() {
    setBusy(true); setError(null);
    try {
      const response = await api(base + '/' + encoded(project.id) + '/register','POST',{ url, type:selected?.type || type, ...(selected && { collection:selected.collection, shelf:selected.id }), revision:project.revision });
      await onSaved(response.project, '已关联工具库条目');
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  return <Overlay title="纳入工具库" subtitle={project.name} onClose={onClose} busy={busy}
    footer={<><Button onClick={onClose} disabled={busy}>取消</Button><Button variant="primary" icon="link" busy={busy} onClick={save}>登记工具引用</Button></>}>
    <div className="form-stack">
      <Field label="来源网址"><select value={url} onChange={(e) => setUrl(e.target.value)}>
        {[project.url,...project.links].map((link) => <option key={link} value={link}>{link}</option>)}</select></Field>
      <Field label="工具类型"><TypeSelector value={type} onChange={setType} customOptions={customOptions} /></Field>
      <p className="muted-small">相同来源的已有工具可直接关联，新条目按网址引用登记。</p>
      {error && <RequestFailure error={error} />}
    </div>
  </Overlay>;
}

function ProjectFilter({ label, value, choices, change }) {
  return <label>{label}<select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
    <option value="">全部</option>{choices.map((v) => <option key={v} value={v}>{v}</option>)}</select></label>;
}

export function ProjectsScreen({ data, query, focusId, onAsset, onCloseFocus, reload, toast }) {
  const [projects,setProjects] = useState([]);
  const [ready,setReady] = useState(false);
  const [error,setError] = useState(null);
  const [dialog,setDialog] = useState(null);
  const [archived,setArchived] = useState(false);
  const [platform,setPlatform] = useState('');
  const [kind,setKind] = useState('');
  const [tag,setTag] = useState('');
  const [group,setGroup] = useState('');
  const [sort,setSort] = useState('updated');
  const [pending,setPending] = useState('');
  const load = useCallback(async () => {
    const rows = await api(base); setProjects(rows); setReady(true); setError(null); return rows;
  },[]);
  useEffect(() => { let alive = true;
    const refresh = () => api(base).then((rows) => { if (alive) { setProjects(rows); setReady(true); setError(null); } })
      .catch((e) => { if (alive) setError(e); });
    void refresh(); window.addEventListener('focus', refresh);
    return () => { alive = false; window.removeEventListener('focus',refresh); };
  },[]);
  function close() { setDialog(null); if (focusId) onCloseFocus(); }
  async function saved(project, message) {
    setProjects((rows) => [project,...rows.filter((p) => p.id !== project.id)]);
    close(); await reload(); toast(message);
  }
  async function archive(project) {
    setPending(project.id);
    try {
      const next = await api(base + '/' + encoded(project.id),'PATCH',{ revision:project.revision, archived:!project.archived });
      setProjects((rows) => rows.map((p) => p.id === next.id ? next : p));
      toast(next.archived ? '已取消收藏，可在已取消列表恢复' : '已恢复收藏');
    } catch (e) { setError(e); } finally { setPending(''); }
  }
  const assets = new Map(data.assets.map((a) => [a.id,a]));
  const scope = projects.filter((p) => p.archived === archived);
  const options = (key) => [...new Set(scope.flatMap((p) => p[key] || []).filter(Boolean))].sort(byName);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = scope.filter((p) => (!platform || p.platform === platform) && (!kind || p.kind === kind) && (!tag || p.tags.includes(tag)) &&
    terms.every((t) => [p.name,p.url,p.platform,p.kind,p.description,p.notes,...p.tags,...p.links].join(' ').toLowerCase().includes(t)));
  filtered.sort((a,b) => sort === 'updated' ? b.updatedAt.localeCompare(a.updatedAt) : byName(a[sort] || '', b[sort] || '') || byName(a.name,b.name));
  const grouped = new Map();
  for (const p of filtered) {
    const groups = !group ? [''] : group === 'tags' ? p.tags.length ? p.tags : ['无标签'] : [p[group] || '未分类'];
    for (const key of groups) { if (!grouped.has(key)) grouped.set(key,[]); grouped.get(key).push(p); }
  }
  useEffect(() => {
    if (!focusId || !ready) return;
    const focused = projects.find((p) => p.id === focusId && !p.archived);
    if (focused) setDialog({ mode:'edit', project:focused });
  }, [focusId, ready]);
  const open = dialog;
  const choices = (label, key, value, change) => <ProjectFilter label={label} value={value} change={change}
    choices={[...new Set([...options(key),...(value ? [value] : [])])]} />;
  return <div className="workspace projects-page" data-enter>
    <div className="page-heading"><div><h1>精选开源项目</h1><p>{filtered.length} 个项目 · {new Set(filtered.map((p) => p.platform)).size} 个平台</p></div>
      <div className="heading-actions"><Button icon="archive" aria-pressed={archived} onClick={() => {
        setArchived(!archived); setKind(''); setTag(''); setPlatform('');
      }}>{archived ? '返回收藏' : '已取消'}</Button><Button variant="primary" icon="plus" onClick={() => setDialog({mode:'edit',project:empty})}>收藏项目</Button></div></div>
    <div className="project-filters">
      {choices('平台','platform',platform,setPlatform)}{choices('类型','kind',kind,setKind)}{choices('用途','tags',tag,setTag)}
      <label>分组<select aria-label="分组" value={group} onChange={(e) => setGroup(e.target.value)}><option value="">不分组</option><option value="platform">平台</option><option value="kind">类型</option><option value="tags">用途</option></select></label>
      <label>排序<select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value)}><option value="updated">最近更新</option><option value="name">项目名称</option><option value="platform">平台</option><option value="kind">项目类型</option></select></label>
    </div>
    {error && <RequestFailure error={error} onRetry={() => load().catch(setError)} />}
    {!ready && !error && <div className="loading-inline" role="status">正在读取收藏</div>}
    {ready && !filtered.length && <Blank icon="star" title={scope.length ? '没有匹配的项目' : archived ? '暂无已取消的收藏' : '收藏第一个开源项目'}
      description={scope.length ? '可以调整搜索词或筛选条件。' : archived ? undefined : '粘贴项目网址即可保存，代码和模型可以以后再取。'} />}
    {[...grouped].map(([heading,rows]) => <section key={heading} className="project-section">
      {heading && <div className="section-heading"><h2>{heading}</h2><small>{rows.length} 项</small></div>}
      <table className="project-table"><thead><tr><th scope="col">项目</th><th scope="col">来源</th><th scope="col">类型与用途</th><th scope="col">关联工具</th><th scope="col">操作</th></tr></thead>
        <tbody>{rows.map((p) => <tr key={p.id} data-project-id={p.id}>
          <td><button className="project-name" onClick={() => setDialog({mode:'edit',project:p})}>{p.name}</button>
            {p.description && <p>{p.description}</p>}{p.notes && <small className="project-note" title={p.notes}>{p.notes}</small>}</td>
          <td><span className="project-platform">{p.platform}</span><ExternalLink compact url={p.url} /></td>
          <td>{p.kind && <strong>{p.kind}</strong>}<div className="project-tags">{p.tags.map((t) => <span key={t}>{t}</span>)}</div>{!p.kind && !p.tags.length && '—'}</td>
          <td><div className="project-tool-links">{p.assetIds.map((id) => assets.has(id) ? <button key={id} className="text-button" onClick={() => onAsset(id)}>{assets.get(id).name}</button> :
            <small key={id}>已回收或不可用</small>)}{!p.assetIds.length && '—'}</div></td>
          <td><div className="wrap-actions">{!p.archived && <IconButton icon="link" label={'纳入工具库 ' + p.name} onClick={() => setDialog({mode:'register',project:p})} />}
            <IconButton icon={p.archived ? 'back' : 'star'} className={p.archived ? '' : 'project-starred'} label={(p.archived ? '恢复收藏 ' : '取消收藏 ') + p.name} disabled={pending === p.id} onClick={() => archive(p)} /></div></td>
        </tr>)}</tbody>
      </table></section>)}
    {open?.mode === 'edit' && <ProjectEditor key={(open.project.id || 'new') + ':' + open.project.revision} project={open.project} assets={data.assets}
      onClose={close} onSaved={saved} onReload={() => load().then((rows) => setDialog({mode:'edit',project:rows.find((p) => p.id === open.project.id)})).catch(setError)} />}
    {open?.mode === 'register' && <RegisterProject project={open.project} onClose={close} onSaved={saved} />}
  </div>;
}
