import React, { useState } from 'react';
import { Blank, Button, Field, Icon, Notice, Overlay, Segments, TypeSelector } from './components.jsx';
import { CustomShelfEditor } from './custom-shelves.jsx';
import { useTaxonomy } from './taxonomy.jsx';
import { RequestFailure } from './request-failure.jsx';
import { diagnose } from './request-diagnostics.js';
import { api } from './api.js';
import { assetSubtypeOptions } from '../shared/asset-subtypes.mjs';
import { collectionFor, purposeLabel } from '../shared/catalog.mjs';

const methods = [
  { id: 'github', label: 'GitHub', icon: 'github' },
  { id: 'local', label: '本地路径', icon: 'folder' },
  { id: 'upload', label: '上传文件', icon: 'upload' },
  { id: 'manual', label: '新建条目', icon: 'pencil' },
];

async function encodeFile(file) {
  if (file.size > 24 * 1024 * 1024) throw new Error('上传文件应在 24 MB 内。较大的资源可以用「本地路径」。');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取上传文件'));
    reader.onloadend = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

export function ImportDialog({ options = {}, onClose, onSuccess, onHarness, offline, onTaxonomyChange }) {
  const taxonomy = useTaxonomy();
  const [editingShelf,setEditingShelf]=useState(false);
  const group = collectionFor(options.collection,taxonomy.groups);
  const choices = group?.shelves.filter((s) => !s.archived && (!s.entity || s.id === 'tools-flow' && options.method !== 'manual') && (!options.shelf || options.shelf === s.id)) || [];
  const starting = choices.find((s) => s.id === options.shelf || s.type === options.type && (!options.subtype || s.subtype === options.subtype)) || choices[0];
  const [method, selectMethod] = useState(options.method || 'github');
  const [form, setForm] = useState({
    url: options.url || '', path: '', type: group ? options.method === 'manual' || options.shelf ? starting?.type || '' : '' : options.type || '', shelf: options.shelf || (options.method==='manual' ? starting?.id : '') || '', name: '', description: '',
    content: '', file: '', subtype: options.subtype || (options.method==='manual'||options.shelf?starting?.subtype:'') || '', ref: '', subpath: '', mode: 'download', localMode: 'copy', autoUpdate: false,
  });
  const [file, setFile] = useState(null);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const creating = options.method === 'manual';
  const globalCustom = !group && taxonomy.byId[form.shelf]?.custom ? taxonomy.byId[form.shelf] : null;
  const customOptions = !group ? taxonomy.groups.flatMap((g)=>g.shelves.filter((s)=>s.custom && !s.archived && !s.entity)
    .map((s)=>({value:s.id,label:g.label+' / '+s.label}))) : [];
  function patch(key, value) { setForm((previous) => ({ ...previous, [key]: value })); }
  function tab(id) { selectMethod(id); setError('');
    if (id==='manual'&&group&&!form.shelf&&starting) setForm((old)=>({...old,shelf:starting.id,type:starting.type,subtype:starting.subtype}));
  }
  function filePicker(event) { setFile(event.target.files[0] ?? null); }
  async function submit(event) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const metadata = { ...((group || globalCustom) && {collection:group?.id || globalCustom.collection,shelf:form.shelf||undefined}), type: form.type || undefined, name: form.name, description: form.description };
      let result;
      if (method === 'github') {
        result = await api('/import/github', 'POST', {
          ...metadata, url: form.url, ref: form.ref || undefined, path: form.subpath || undefined,
          mode: form.mode, autoUpdate: form.autoUpdate,
        });
      } else if (method === 'local') {
        result = await api('/import/local', 'POST', { ...metadata, path: form.path, mode: form.localMode });
      } else if (method === 'upload') {
        if (!file) throw new Error('请先选择要上传的文件');
        result = await api('/import/upload', 'POST', { ...metadata, filename: file.name, data: await encodeFile(file) });
      } else {
        result = await api('/assets', 'POST', { ...metadata, type: form.type || 'skill', file: form.file || undefined,
          content: form.content.trim() ? form.content : undefined, subtype: form.subtype || undefined,
          purposes: options.purpose ? [options.purpose] : undefined });
      }
      await onSuccess(result);
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  }
  return <><Overlay title={creating ? '新建工具' : '导入工具'}
    subtitle={creating ? (options.purpose ? purposeLabel(options.purpose) : undefined) : '从代码仓库、本机文件或已安装软件添加'}
    icon={<span className="dialog-symbol"><Icon name={creating ? 'plus' : 'folder-input'} size={21} /></span>} onClose={onClose} busy={busy}
    footer={<>{!creating && !group && <button type="button" className="text-button go-harness" onClick={onHarness} disabled={busy}
      title="复制已装在 Codex 等软件中的工具到 AgentTB">
      <Icon name="plug" size={15} />导入本机已装工具</button>}
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button icon={method === 'manual' ? 'plus' : 'download'} variant="primary" disabled={busy} onClick={submit}>
        {busy ? '正在导入…' : creating ? '新建工具' : method === 'manual' ? '新建条目' : method === 'github' && form.mode === 'reference' ? '保存来源' : '导入'}
      </Button></>}>
    {!creating && <Segments tabs={methods} value={method} onChange={tab} label="导入方式" />}
    <form className="form-stack import-form" onSubmit={submit}>
      {method === 'manual' && !creating && <p className="muted-small">填写或粘贴内容，保存为一个本地工具。也可以先让外部 Agent 写好文件，再导入。</p>}
      {method === 'github' && <>
        <Field label="GitHub 地址" hint="支持仓库、文件、子目录和 Release 下载链接。">
          <input value={form.url} onChange={(event) => patch('url', event.target.value)}
            placeholder="https://github.com/用户名/仓库名" spellCheck="false" inputMode="url" required />
        </Field>
        <Field label="保存方式">
          <select value={form.mode} onChange={(event) => patch('mode', event.target.value)}>
            <option value="download">下载到本地库</option><option value="reference">只保存来源与锁定版本</option>
          </select>
        </Field>
        {offline && <Notice>离线模式下可以登记链接，恢复联网后再补齐文件。</Notice>}
        <button type="button" className="text-button align-start" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>
          <Icon name={advanced ? 'down' : 'chevron'} size={15} />版本和更新选项
        </button>
        {advanced && <div className="form-subgroup">
          <Field label="分支、标签或 Commit"><input value={form.ref} onChange={(event) => patch('ref', event.target.value)} placeholder="使用来源的默认分支" /></Field>
          <Field label="仓库子路径"><input value={form.subpath} onChange={(event) => patch('subpath', event.target.value)} placeholder="例如 skills/video" /></Field>
          <label className="check-row"><input type="checkbox" checked={form.autoUpdate} onChange={(event) => patch('autoUpdate', event.target.checked)} />纳入定时更新</label>
        </div>}
      </>}
      {method === 'local' && <>
        <Field label="文件或目录的绝对路径">
          <input value={form.path} onChange={(event) => patch('path', event.target.value)}
            placeholder={'例如 D:\\Projects\\MyTools'} spellCheck="false" />
        </Field>
        <Field label="保存方式" hint="复制后可随库携带和编辑。引用模式会读取原始位置。">
          <select value={form.localMode} onChange={(event) => patch('localMode', event.target.value)}>
            <option value="copy">复制入库</option><option value="link">保留本地引用</option>
          </select>
        </Field>
      </>}
      {method === 'upload' && <label className="upload-zone"
        onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
          event.preventDefault(); setFile(event.dataTransfer.files[0] ?? null);
        }}>
        <Icon name={file ? 'file' : 'upload'} size={25} />
        <strong>{file ? file.name : '选择或拖入文件'}</strong>
        <small>单个文件，最大 24 MB</small>
        <input aria-label="选择文件" type="file" onChange={filePicker} />
      </label>}
      <div className="form-grid">
        <Field label="工具名称"><input value={form.name} onChange={(event) => patch('name', event.target.value)}
          placeholder={method === 'manual' ? '输入名称' : '从文件或仓库识别'} /></Field>
        <Field label={group?'小类':'类型'}>{group ? <select aria-label="小类" value={form.shelf} required={method==='manual'}
          onChange={(e)=>{const s=choices.find((x)=>x.id===e.target.value);setForm((old)=>({...old,shelf:s?.id||'',type:s?.type||'',subtype:s?.subtype||''}));}}>
          {method!=='manual'&&!options.shelf&&<option value="">自动识别本大类</option>}
          {choices.map((s)=><option key={s.id} value={s.id}>{s.label}</option>)}</select> :
          <TypeSelector aria-label="类型" automatic={method !== 'manual'} customOptions={customOptions} value={globalCustom?.id || form.type || (method === 'manual' ? 'skill' : '')}
          onChange={(value) => {const s=taxonomy.byId[value];setForm((current) => ({ ...current, type:s?.custom?s.type:value,
            shelf:s?.custom?s.id:'',subtype:s?.custom?s.subtype:'' }));}} />}</Field>
      </div>
      {!options.shelf && <div className="align-end"><Button variant="quiet" icon="plus" onClick={()=>setEditingShelf(true)}>新建自定义小类</Button></div>}
      {!group && !globalCustom && method === 'manual' && assetSubtypeOptions(form.type).length > 0 && <Field label="内容类别">
        <select aria-label="内容类别" value={form.subtype} onChange={(event) => patch('subtype', event.target.value)}>
          <option value="">使用类型默认值</option>
          {assetSubtypeOptions(form.type).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>}
      {form.subtype === 'memory' && method === 'manual' && <p className="muted-small">新记忆默认仅在本机工作台可见。</p>}
      {(method === 'manual' || advanced) && <Field label="用途简介">
        <input value={form.description} onChange={(event) => patch('description', event.target.value)} placeholder="这项工具能做什么？" />
      </Field>}
      {method === 'manual' && <>
        <Field label="文件名"><input value={form.file} onChange={(event) => patch('file', event.target.value)} placeholder={form.type === 'skill' || !form.type ? 'SKILL.md' : '内容.md'} /></Field>
        <Field label="文件内容"><textarea className="monospace" rows={6} value={form.content} onChange={(event) => patch('content', event.target.value)} /></Field>
      </>}
      {error && <RequestFailure error={error} title="导入未完成">
        {method === 'github' && diagnose(error).recoveryUrl && <Button icon="branch" onClick={() => {
          setForm((value) => ({ ...value, url: diagnose(error).recoveryUrl, ref: '', subpath: '' }));
          setError('');
        }}>改用较小的构建目录</Button>}
      </RequestFailure>}
      <button className="visually-hidden" type="submit" tabIndex={-1}>提交导入</button>
    </form>
  </Overlay>{editingShelf && <CustomShelfEditor collection={group?.id} assetOnly onClose={()=>setEditingShelf(false)}
    onSaved={async (created)=>{await onTaxonomyChange();setForm((current)=>({...current,shelf:created.id,type:created.type,subtype:created.subtype||''}));setEditingShelf(false);}}/>}</>;
}
