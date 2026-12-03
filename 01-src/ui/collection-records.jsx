import React, { useState } from 'react';
import { api, encoded } from './api.js';
import { Button, Field, IconButton, Overlay, TypeIcon } from './components.jsx';
import { ProfileEditor } from './profiles.jsx';
import { BookDrawer, BookEditor, EntryEditor } from './memory-books.jsx';
import { FlowDetailsDialog, newGraph } from './flows.jsx';
import { AuthorConnection } from './author-connection.jsx';
import { RequestFailure } from './request-failure.jsx';
import { useTaxonomy } from './taxonomy.jsx';
import { CustomShelfEditor, ShelfManager } from './custom-shelves.jsx';

export function StructuredCard({ item, onOpen, onRemove, list }) {
  const {byId:shelfById}=useTaxonomy();
  const label = shelfById[item.customShelfId || item.shelf]?.label || item.type;
  const detail = item.entity === 'book' ? item.noteCount + ' 条记忆 · ' + item.documentCount + ' 份文档' :
    item.entity === 'entry' ? [item.kind, item.author?.name, item.context].filter(Boolean).join(' · ') :
      item.entity === 'flow' ? (item.nodeCount ?? item.nodes?.length ?? 0) + ' 个节点' :
        item.entity === 'profile' ? (item.harnessIds?.length || 0) + ' 个已授权 Harness' : item.kind;
  return <article className={'asset-card structured-card' + (list ? ' asset-row' : '')} data-record-id={item.id}>
    <button type="button" className="structured-open" onClick={() => onOpen(item)}>
      <TypeIcon type={shelfById[item.shelf]?.type} size={42} /><span><small>{label}</small><strong>{item.name}</strong>
        {item.description && <span>{item.description}</span>}<small>{detail}</small></span></button>
    {item.entity !== 'harness' && <IconButton icon="archive" label={'归档 ' + item.name} onClick={() => onRemove(item)} />}</article>;
}

export function CollectionRecordDialog({ action, data, onChange, onClose, onAsset, reload, toast, navigate, onFlowCreate }) {
  const [problem, setProblem] = useState(null), [busy, setBusy] = useState(false), [name, setName] = useState(action.item?.name || '');
  const {byId:shelfById,groups}=useTaxonomy();
  const [addingShelf,setAddingShelf]=useState(false);
  const { item, shelf, purpose, mode } = action;
  const base = shelf?.baseId || shelf?.id;
  const customShelfId = shelf?.custom ? shelf.id : undefined;
  const done = async (message) => { await reload(); onClose(); if (message) toast(message); };
  const commit = async (fn) => { setBusy(true); setProblem(null); try { await fn(); } catch (e) { setProblem(e); } finally { setBusy(false); } };
  if (mode === 'shelves') return <ShelfManager collection={action.collection.id} data={data} reload={reload} onClose={onClose}/>;
  if (mode === 'choose') {
    const group = groups.find((g)=>g.id === action.collection.id);
    return <><Overlay title={'在「' + group.label + '」中新建'} onClose={onClose}>
      <div className="category-choices">{group.shelves.filter((s)=>!s.archived).map(s =>
        <Button key={s.id} icon="plus" onClick={() => action.select(s.id,s)}>{s.label}</Button>)}</div>
      <div className="shelf-create-action"><Button icon="plus" onClick={()=>setAddingShelf(true)}>新建自定义小类</Button></div>
    </Overlay>{addingShelf && <CustomShelfEditor collection={group.id} onClose={()=>setAddingShelf(false)}
      onSaved={async (created)=>{await reload();setAddingShelf(false);action.select(created.id,created);}}/>}</>;
  }
  if (mode === 'archive') return <Overlay title={'归档' + shelfById[item.shelf].label} subtitle={item.name} busy={busy} onClose={onClose}
    footer={<><Button onClick={onClose}>取消</Button><Button onClick={() => commit(async () => {
      let path = item.entity === 'entry' ? '/books/' + encoded(item.bookId) + '/entries/' + encoded(item.id) : '/' + ({ profile: 'profiles', book: 'books', flow: 'flows' })[item.entity] + '/' + encoded(item.id);
      if (item.entity === 'flow') path += '/permissions';
      await api(path, 'PATCH', { revision: item.revision, archived: true }); await done('已归档');
    })} busy={busy}>确认归档</Button></>}>
    <p>{item.entity === 'entry' ? '可在所属资料库的已归档列表恢复。' : '可在回收区恢复。'}</p>{problem && <RequestFailure error={problem} />}</Overlay>;
  if (mode === 'book') return <BookDrawer id={action.bookId} initialEntry={action.entryId} data={data} reload={reload} toast={toast} onClose={onClose} />;
  if (shelf?.entity === 'book' || shelf?.entity === 'entry' && !data.books.length) return <BookEditor data={data} customShelfId={shelf?.entity==='book'?customShelfId:undefined} sourceMode={action.sourceMode} kind={base === 'knowledge-book' ? 'knowledge' : 'memory'} purpose={purpose}
    onClose={onClose} onSaved={async b => { await reload(); onChange(shelf.entity === 'entry' ? { mode: 'add', shelf, bookId: b.id } : { mode: 'book', bookId: b.id }); }} />;
  if (shelf?.entity === 'entry') return <EntryEditor customShelfId={customShelfId} books={data.books} bookId={action.bookId} onClose={onClose} onSaved={async (id, entry) => { await reload(); onChange({ mode: 'book', bookId: id, entryId: entry.id }); }} />;
  if (shelf?.entity === 'profile') return <ProfileEditor profile={item} customShelfId={customShelfId} purpose={purpose} data={data} onAsset={onAsset} onClose={onClose} onSaved={() => done('已保存角色配置')} />;
  if (shelf?.entity === 'flow') return <FlowDetailsDialog kind={base === 'agent-flow' ? 'workflow' : 'tools'} purpose={purpose} onClose={onClose}
    onSave={async fields => { await onFlowCreate({ ...newGraph(fields.name, base === 'agent-flow' ? 'workflow' : 'tools'), ...fields, customShelfId }); onClose(); }} />;
  if (shelf?.entity === 'harness' && !item) return <AuthorConnection customShelfId={customShelfId} reload={reload} toast={toast} onClose={onClose} />;
  if (item?.entity === 'harness') return <Overlay title="Harness 接入" onClose={onClose} busy={busy}
    footer={<><Button onClick={() => { onClose(); navigate('harness'); }}>管理软件接入</Button><Button icon="save" busy={busy} onClick={() => commit(async () => {
      await api('/harnesses/' + encoded(item.id), 'PATCH', { ...item, name }); await done('已保存接入名称');
    })}>保存</Button></>}>
    <div className="form-stack"><Field label="名称"><input value={name} onChange={e => setName(e.target.value)} /></Field>
      <p>{item.kind} · {item.enabled ? '已启用' : '已暂停'}</p>{problem && <RequestFailure error={problem} />}</div></Overlay>;
  return null;
}
