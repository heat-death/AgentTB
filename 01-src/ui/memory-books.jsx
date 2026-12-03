import React, { useEffect, useState } from 'react';
import { api, encoded, time } from './api.js';
import { Blank, Button, Field, IconButton, Overlay, PurposeChooser } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';

const kinds = ['事实', '决策', '偏好', '交接', '笔记'];
const base = (id) => '/books/' + encoded(id);

export function BookEditor({ book, kind = 'memory', data, purpose, sourceMode, customShelfId, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    name: book?.name || '', description: book?.description || '', kind: book?.kind || kind,
    purposes: book?.purposes || [purpose || 'knowledge'], readers: book?.readers || [], writers: book?.writers || [], mode: book ? 'keep' : sourceMode || 'native', path: ''
  }));
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const patch = (key, value) => setForm((old) => ({ ...old, [key]: value }));
  const host = window.chrome?.webview;
  useEffect(() => {
    if (!host) return;
    const selected = e => { if (e.data?.action === 'agenttb.document-folder' && typeof e.data.path === 'string') patch('path', e.data.path); };
    host.addEventListener('message', selected); return () => host.removeEventListener('message', selected);
  }, [host]);
  const identity = form.kind === 'memory' ? '记忆库' : '知识库';
  async function save(e) {
    e.preventDefault(); if (busy) return; setBusy(true); setError(null);
    try {
      const { mode, path, ...fields } = form;
      const value = await api(book ? base(book.id) : '/books', book ? 'PATCH' : 'POST', {
        ...fields, revision: book?.revision, ...(!book && {customShelfId}),
        ...(['link', 'copy'].includes(mode) && { source: { mode, path } })
      });
      await onSaved(value);
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  return <Overlay drawer resizable title={(book ? '编辑' : '新建') + identity} busy={busy} onClose={onClose}
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" icon="save" form="book-editor" type="submit" busy={busy}>保存{identity}</Button></>}>
    <form id="book-editor" className="form-stack" onSubmit={save}>
      <Field label="库名称"><input autoFocus required value={form.name} onChange={e => patch('name', e.target.value)} /></Field>
      <Field label="说明"><textarea rows="2" value={form.description} onChange={e => patch('description', e.target.value)} /></Field>
      <Field label="文档来源"><select aria-label="文档来源" value={form.mode} onChange={e => patch('mode', e.target.value)}>
        {book ? <option value="keep">保留当前来源</option> : <option value="native">创建空库</option>}
        <option value="copy">导入本地文档目录（复制）</option><option value="link">链接本地文档目录（只读）</option></select></Field>
      {['link', 'copy'].includes(form.mode) && <Field label="文档目录" hint="支持 Markdown、文本、CSV、JSON、PDF 和 Office 文档，保留子目录结构。">
        <input required placeholder="本地文档目录绝对路径" value={form.path} onChange={e => patch('path', e.target.value)} /></Field>}
      {host && ['link', 'copy'].includes(form.mode) && <Button icon="folder" onClick={() => host.postMessage('agenttb.choose-document-folder')}>选择文件夹…</Button>}
      <div className="field"><span>用途</span><PurposeChooser values={form.purposes} onChange={v => patch('purposes', v)} /></div>
      <fieldset className="book-permissions"><legend>Agent 访问权限</legend><p>默认仅本机工作台可见。允许写入的身份也可以读取。</p>
        {data.harnesses.map(h => <div key={h.id}><strong>{h.name}</strong>{['readers', 'writers'].map((key, i) =>
          <label key={key} className="check-row"><input type="checkbox" aria-label={h.name + (i ? ' 可写入' : ' 可读取')}
            checked={form[key].includes(h.id) || !i && form.writers.includes(h.id)} disabled={!i && form.writers.includes(h.id)}
            onChange={e => patch(key, e.target.checked ? [...form[key], h.id] : form[key].filter(v => v !== h.id))} />{i ? '写入' : '读取'}</label>)}</div>)}
      </fieldset>
      {error && <RequestFailure error={error} />}
    </form></Overlay>;
}

export function EntryEditor({ books, bookId, entry, customShelfId, onClose, onSaved }) {
  const [target, setTarget] = useState(bookId || books[0]?.id || '');
  const [form, setForm] = useState(() => ({ title: entry?.title || '', body: entry?.body || '', kind: entry?.kind || '笔记', context: entry?.context || '', tags: entry?.tags?.join('、') || '' }));
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const patch = (key, value) => setForm((old) => ({ ...old, [key]: value }));
  async function save(e) {
    e.preventDefault(); if (!target || busy) return; setBusy(true); setError(null);
    try {
      const res = await api(base(target) + '/entries' + (entry ? '/' + encoded(entry.id) : ''), entry ? 'PATCH' : 'POST',
        { ...form, revision: entry?.revision, ...(!entry && {customShelfId}), tags: form.tags.split(/[、,，]/).map(s => s.trim()).filter(Boolean) });
      await onSaved(target, res);
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  return <Overlay drawer resizable title={entry ? '编辑记忆条目' : '记录一条记忆'} busy={busy} onClose={onClose}
    footer={<><Button onClick={onClose} disabled={busy}>取消</Button><Button type="submit" form="entry-editor" variant="primary" busy={busy} disabled={!target}>保存条目</Button></>}>
    <form id="entry-editor" className="form-stack" onSubmit={save}>
      <Field label="所属资料库"><select aria-label="所属资料库" value={target} disabled={!!bookId || !!entry} onChange={e => setTarget(e.target.value)}>
        {books.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <Field label="标题"><input autoFocus required value={form.title} onChange={e => patch('title', e.target.value)} /></Field>
      <div className="form-grid"><Field label="记忆类别"><select aria-label="记忆类别" value={form.kind} onChange={e => patch('kind', e.target.value)}>
        {kinds.map(k => <option key={k}>{k}</option>)}</select></Field>
        <Field label="任务或项目"><input value={form.context} onChange={e => patch('context', e.target.value)} /></Field></div>
      <Field label="正文"><textarea required rows="8" value={form.body} onChange={e => patch('body', e.target.value)} /></Field>
      <Field label="标签"><input value={form.tags} onChange={e => patch('tags', e.target.value)} placeholder="多个标签用逗号分开" /></Field>
      {error && <RequestFailure error={error} />}
    </form></Overlay>;
}

export function BookDrawer({ id, initialEntry, data, reload, toast, onClose }) {
  const [book, setBook] = useState(null), [rows, setRows] = useState(null), [detail, setDetail] = useState(null), [edit, setEdit] = useState('');
  const [error, setError] = useState(null), [busy, setBusy] = useState(false), [tick, setTick] = useState(0);
  const [q, setQ] = useState(''), [kind, setKind] = useState(''), [author, setAuthor] = useState(''), [offset, setOffset] = useState(0), [archived, setArchived] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const path = base(id);
  useEffect(() => {
    const c = new AbortController(); setError(null);
    let sequence = 0;
    const refresh = () => {
      const serial = ++sequence; return Promise.all([api(path, 'GET', undefined, { signal: c.signal }), api(path + '/entries?' + new URLSearchParams({ q, kind, author, archived, offset, limit: 30 }), 'GET', undefined, { signal: c.signal })])
        .then(([b, r]) => { if (!c.signal.aborted && serial === sequence) { setBook(b); setRows(r); } }).catch(e => { if (!c.signal.aborted && serial === sequence) setError(e); });
    };
    void refresh(); const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    window.addEventListener('focus', refresh); return () => { c.abort(); clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [path, q, kind, author, archived, offset, tick]);
  useEffect(() => {
    if (!initialEntry) return; const c = new AbortController(); api(path + '/entries/' + encoded(initialEntry), 'GET', undefined, { signal: c.signal })
      .then(d => { if (!c.signal.aborted) setDetail(d); }).catch(e => { if (!c.signal.aborted) setError(e); }); return () => c.abort();
  }, [path, initialEntry]);
  async function changed() { setTick(v => v + 1); await reload(); }
  async function action(task) { setBusy(true); setError(null); try { await task(); } catch (e) { setError(e); } finally { setBusy(false); } }
  const open = (row) => action(async () => setDetail(await api(path + '/entries/' + encoded(row.id))));
  const memoryName = book?.kind === 'knowledge' ? '知识库' : '记忆库';
  return <><Overlay drawer resizable className="memory-drawer" title={book?.name || '资料库'} subtitle={book && memoryName + ' · ' + book.entryCount + ' 项'} busy={busy} onClose={onClose}
    footer={<><Button onClick={onClose}>关闭</Button>{book && !book.archived && <Button icon="plus" variant="primary" onClick={() => { setDetail(null); setEdit('entry'); }}>记录一条记忆</Button>}</>}>
    {error && <RequestFailure error={error} />}
    {book && <div className="form-stack">
      <div className="pane-title"><p>{book.description}</p><Button icon="pencil" onClick={() => setEdit('book')}>编辑资料库</Button></div>
      <div className="book-source"><strong>{({ native: '本地结构化库', copy: '已导入的文档目录', link: '链接的本地文档库' })[book.source.mode]}</strong>
        {book.source.detached && <small>需要重新链接目录</small>}{(book.source.path || book.source.folder) && <code>{book.source.path || book.source.folder}</code>}
        {book.source.mode !== 'native' && !book.source.detached && <Button icon="refresh" busy={busy} onClick={() => action(async () => {
          await api(path, 'PATCH', { revision: book.revision, refresh: true }); await changed(); toast('文档索引已更新');
        })}>刷新文档索引</Button>}</div>
      <div className="book-filters"><input type="search" aria-label="搜索库内条目" value={q} placeholder="搜索标题、任务、标签、记忆正文" onChange={e => { setQ(e.target.value); setOffset(0); }} />
        <select aria-label="按记忆类别" value={kind} onChange={e => { setKind(e.target.value); setOffset(0); }}><option value="">全部类别</option>{[...kinds, '文档'].map(k => <option key={k}>{k}</option>)}</select>
        <select aria-label="按记录者筛选" value={author} onChange={e => { setAuthor(e.target.value); setOffset(0); }}><option value="">全部记录者</option>
          {(rows?.authors || []).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <Button aria-pressed={archived} onClick={() => { setArchived(!archived); setOffset(0); }}>{archived ? '返回在用' : '已归档'}</Button></div>
      {rows && !rows.items.length && <Blank icon="book" title={archived ? '暂无归档条目' : '当前没有匹配的记忆或文档'} />}
      <div className="book-records">{rows?.items.map(r => <div key={r.id}><button type="button" onClick={() => open(r)}>
        <strong>{r.title}</strong><small>{[r.kind, r.author?.name || r.path, r.context, time(r.updatedAt)].filter(Boolean).join(' · ')}</small></button>
        {r.origin !== 'link' && r.origin !== 'import' && <IconButton icon={archived ? 'back' : 'archive'} label={(archived ? '恢复 ' : '归档 ') + r.title} onClick={() => setConfirm(r)} />}</div>)}</div>
      {(offset > 0 || rows?.nextOffset != null) && <div className="wrap-actions"><Button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 30))}>上一页</Button>
        <span>共 {rows?.total} 项</span><Button disabled={rows?.nextOffset == null} onClick={() => setOffset(rows.nextOffset)}>下一页</Button></div>}
    </div>}
  </Overlay>
    {detail && !edit && <Overlay drawer resizable title={detail.title} subtitle={[detail.kind, detail.author?.name, detail.context].filter(Boolean).join(' · ')} onClose={() => setDetail(null)}
      footer={<><Button onClick={() => setDetail(null)}>返回资料库</Button>{detail.revision && !detail.archived && <Button icon="pencil" onClick={() => setEdit('entry')}>编辑条目</Button>}</>}>
      {detail.path && <code>{detail.path}</code>}{detail.body != null && <pre className="memory-body">{detail.body}</pre>}
      {detail.download && <a className="button" href={path.replace('/books', '/api/books') + '/file/' + encoded(detail.id)} download={detail.title}>下载源文档</a>}
    </Overlay>}
    {edit === 'book' && <BookEditor book={book} data={data} onClose={() => setEdit('')} onSaved={async () => { setEdit(''); await changed(); }} />}
    {edit === 'entry' && <EntryEditor books={data.books || []} bookId={id} entry={detail} onClose={() => setEdit('')} onSaved={async () => { setEdit(''); setDetail(null); await changed(); }} />}
    {confirm && <Overlay title={(confirm.archived ? '恢复' : '归档') + '记忆条目'} subtitle={confirm.title} busy={busy} onClose={() => setConfirm(null)}
      footer={<><Button onClick={() => setConfirm(null)}>取消</Button><Button onClick={() => action(async () => {
        await api(path + '/entries/' + encoded(confirm.id), 'PATCH', { revision: confirm.revision, archived: !confirm.archived }); setConfirm(null); await changed();
      })}>{confirm.archived ? '恢复' : '归档'}</Button></>}>
      {error && <RequestFailure error={error} />}</Overlay>}
  </>;
}
