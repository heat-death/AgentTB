import React, { useState } from 'react';
import { COLLECTIONS, acceptsMember, catalogItems, catalogTaxonomy, shelfById } from '../shared/catalog.mjs';
import { api, encoded } from './api.js';
import { Blank, Button, Field, IconButton, Overlay } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';
import { useTaxonomy } from './taxonomy.jsx';

const baseLabel = (id) => shelfById[id]?.label || '通用文件';
const pathFor = (id) => '/shelves/' + encoded(id);

export function CustomShelfEditor({ collection, shelf, assetOnly = false, onClose, onSaved }) {
  const [parent, setParent] = useState(collection || 'tools');
  const standard = COLLECTIONS.find((g) => g.id === parent);
  const [name, setName] = useState(shelf?.label || '');
  const [base, setBase] = useState(shelf?.baseId || (parent === 'config' ? 'prompt' : 'generic'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function save(event) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const row = shelf ? await api(pathFor(shelf.id), 'PATCH', { label: name, revision: shelf.revision }) :
        await api('/shelves', 'POST', { collection: parent, label: name, baseId: base });
      await onSaved(catalogTaxonomy([row]).byId[row.id]);
    } catch (problem) { setError(problem); }
    finally { setBusy(false); }
  }
  return <Overlay title={shelf ? '重命名小类' : '新建自定义小类'} subtitle={standard.label} busy={busy} onClose={onClose}
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button><Button type="submit" form="custom-shelf-form"
      variant="primary" icon={shelf ? 'save' : 'plus'} busy={busy} disabled={!name.trim()}>{shelf ? '保存名称' : '创建小类'}</Button></>}>
    <form id="custom-shelf-form" className="form-stack" onSubmit={save}>
      {!collection && <Field label="所属大类"><select aria-label="所属大类" value={parent} onChange={(e) => {
        setParent(e.target.value); setBase(e.target.value === 'config' ? 'prompt' : 'generic');
      }}>{COLLECTIONS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select></Field>}
      <Field label="小类名称"><input autoFocus required maxLength={64} value={name} onChange={(e) => setName(e.target.value)}
        placeholder={parent === 'config' ? '例如：品牌口吻' : '输入小类名称'} /></Field>
      {!shelf && <Field label="编辑方式" hint="通用文件可存放自定义内容。选择标准类型可沿用它的编辑器。">
        <select aria-label="编辑方式" value={base} onChange={(e) => setBase(e.target.value)}>
          <option value="generic">通用文件</option>
          {standard.shelves.filter((s) => !assetOnly || !s.entity).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select></Field>}
      {error && <RequestFailure error={error} />}
    </form>
  </Overlay>;
}

function ShelfMembers({ shelf, data, reload, onClose }) {
  const taxonomy = useTaxonomy();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const items = catalogItems(data).filter((item) => (item.customShelfId === shelf.id ||
    acceptsMember(shelf, item, taxonomy.byId[item.customShelfId])) && item.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(b.customShelfId === shelf.id) - Number(a.customShelfId === shelf.id) || a.name.localeCompare(b.name, 'zh-CN'));
  async function assign(item, detach) {
    setBusy(item.id); setError(null);
    try {
      await api(pathFor(shelf.id) + '/members', 'POST', { kind: item.entity || 'asset', id: item.id, previousShelfId: item.customShelfId || '', detach });
      await reload();
    } catch (e) { setError(e); if (e.code === 'revision_conflict') await reload(); }
    finally { setBusy(''); }
  }
  return <Overlay drawer resizable title={shelf.label + ' · 条目归类'} onClose={onClose} busy={!!busy}>
    <div className="form-stack">
      <input type="search" aria-label="查找可归类条目" placeholder="搜索当前大类中适用的条目" value={query} onChange={(e) => setQuery(e.target.value)} />
      {error && <RequestFailure error={error} />}
      {!items.length && <Blank icon="folder" title="没有匹配的条目" />}
      <div className="custom-shelf-list">{items.map((item) => {
        const assigned = item.customShelfId === shelf.id;
        return <div key={(item.entity || 'asset') + item.id} className="custom-shelf-row">
          <span><strong>{item.name}</strong><small>{taxonomy.byId[item.customShelfId]?.label || '标准小类'}</small></span>
          {assigned && item.type === 'resource' ? <small>已归入</small> : <Button disabled={!!busy || !assigned && shelf.archived} busy={busy === item.id}
            aria-label={(assigned ? '归回标准小类 ' : '归入 ') + item.name} onClick={() => assign(item, assigned)}>{assigned ? '归回标准小类' : '归入'}</Button>}
        </div>;
      })}</div>
    </div>
  </Overlay>;
}

export function ShelfManager({ collection, data, reload, onClose }) {
  const taxonomy = useTaxonomy();
  const group = taxonomy.groups.find((g) => g.id === collection);
  const custom = group.shelves.filter((s) => s.custom);
  const items = catalogItems(data);
  const [editing, setEditing] = useState('');
  const [members, setMembers] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  async function toggle(shelf) {
    setBusy(shelf.id); setError(null);
    try { await api(pathFor(shelf.id), 'PATCH', { revision: shelf.revision, archived: !shelf.archived }); await reload(); }
    catch (e) { setError(e); if (e.code === 'revision_conflict') await reload(); }
    finally { setBusy(''); }
  }
  return <><Overlay title="管理自定义小类" subtitle={group.label} onClose={onClose} busy={!!busy}
    footer={<><Button onClick={onClose}>完成</Button><Button variant="primary" icon="plus" onClick={() => setEditing('new')}>新建自定义小类</Button></>}>
    <div className="form-stack">{error && <RequestFailure error={error} />}
      {!custom.length ? <Blank icon="folder" title="还没有自定义小类" /> :
        <div className="custom-shelf-list">{custom.map((s) => <div key={s.id} className="custom-shelf-row">
          <span><strong>{s.label}</strong><small>{baseLabel(s.baseId)} · {items.filter((i) => i.customShelfId === s.id).length} 项{s.archived ? ' · 已停用' : ''}</small></span>
          <div className="wrap-actions"><IconButton icon="pencil" label={'重命名 ' + s.label} onClick={() => setEditing(s.id)} />
            <Button aria-label={'管理条目 ' + s.label} onClick={() => setMembers(s.id)}>归类</Button>
            <Button aria-label={(s.archived ? '恢复 ' : '停用 ') + s.label} disabled={!!busy} onClick={() => toggle(s)}>{s.archived ? '恢复' : '停用'}</Button></div>
        </div>)}</div>}
    </div>
  </Overlay>
    {editing && <CustomShelfEditor collection={collection} shelf={taxonomy.byId[editing]} onClose={() => setEditing('')}
      onSaved={async () => { await reload(); setEditing(''); }} />}
    {members && <ShelfMembers shelf={taxonomy.byId[members]} data={data} reload={reload} onClose={() => setMembers('')} />}
  </>;
}
