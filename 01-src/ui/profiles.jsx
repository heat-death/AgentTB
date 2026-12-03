import React, { useEffect, useState } from 'react';
import { subtypeTags } from '../shared/asset-subtypes.mjs';
import { api, encoded } from './api.js';
import { Blank, Button, Field, Icon, IconButton, Overlay, PurposeChooser, TypeIcon } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';
import './profiles.css';

const tools = new Set(['skill', 'mcp', 'plugin', 'script', 'api', 'automation', 'command']);
const referenceLimit = 100;

function emptyProfile() {
  return { name: '', description: '', soulId: null, ruleIds: [], promptIds: [], toolIds: [], memoryIds: [], bookIds: [], purposes: [], harnessIds: [] };
}

function profileDraft(profile) {
  return { ...emptyProfile(), ...profile };
}

function optionsFor(assets) {
  const result = { soulId: [], ruleIds: [], promptIds: [], toolIds: [], memoryIds: [] };
  for (const asset of assets) {
    const tags = subtypeTags(asset);
    if (tags.includes('identity')) result.soulId.push(asset);
    if (tags.includes('rule') || tags.includes('global')) result.ruleIds.push(asset);
    if (tags.includes('prompt') || tags.includes('playbook')) result.promptIds.push(asset);
    if (tags.includes('memory')) result.memoryIds.push(asset);
    if (tools.has(asset.type)) result.toolIds.push(asset);
  }
  for (const list of Object.values(result)) list.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  return result;
}

function RefLink({ asset, id, onAsset }) {
  if (!asset) return <span className="profile-missing" title={id}>已不可用</span>;
  return <button type="button" className="text-button profile-ref-link" onClick={() => onAsset(id)}
    aria-label={asset.name} title={'打开 ' + asset.name}>{asset.name}<Icon name="arrow" size={13} /></button>;
}

function ReferencePicker({ label, options, value, assets, onChange, onAsset }) {
  const choices = options.filter(({ id }) => !value.includes(id));
  const limit = value.length >= referenceLimit;
  return <section className="profile-field-group">
    <Field label={'加入' + label}>
      <select aria-label={'加入' + label} value="" disabled={!choices.length || limit} onChange={(event) => {
        if (event.target.value) onChange([...value, event.target.value]);
      }}>
        <option value="">{limit ? '已达到引用数量上限' : choices.length ? '从工具库选择' : '暂无可加入的条目'}</option>
        {choices.map((asset) => <option key={asset.id} value={asset.id}>
          {asset.name}{!asset.enabled ? '（已停用）' : ''}
        </option>)}
      </select>
    </Field>
    {!!value.length && <ul className="profile-references" aria-label={'已选' + label}>
      {value.map((id) => <li key={id}>
        <RefLink asset={assets.get(id)} id={id} onAsset={onAsset} />
        <IconButton icon="close" label={'移除 ' + (assets.get(id)?.name ?? '不可用引用')}
          onClick={() => onChange(value.filter((entry) => entry !== id))} />
      </li>)}
    </ul>}
  </section>;
}

export function ProfileEditor({ profile, purpose, customShelfId, data, onAsset, onSaved, onClose }) {
  const [base, setBase] = useState(profile ?? null);
  const [draft, setDraft] = useState(() => profileDraft(profile || (purpose ? {purposes:[purpose]} : null)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const assets = new Map(data.assets.map((entry) => [entry.id, entry]));
  const options = optionsFor(data.assets);
  const harnesses = new Map(data.harnesses.map((entry) => [entry.id, entry]));
  const selectedSoul = assets.get(draft.soulId);
  const selectedRefs = [draft.soulId, ...draft.ruleIds, ...draft.promptIds, ...draft.toolIds, ...draft.memoryIds].filter(Boolean);
  const blocked = selectedRefs.some((id) => {
    const asset = assets.get(id);
    return !asset?.enabled || (Array.isArray(asset.scopes) && draft.harnessIds.some((host) => !asset.scopes.includes(host)));
  });

  function update(key, value) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  async function save(event) {
    event.preventDefault();
    if (busy || !draft.name.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const payload = Object.fromEntries(Object.keys(emptyProfile())
        .filter((key) => !base || JSON.stringify(draft[key]) !== JSON.stringify(base[key]))
        .map((key) => [key, draft[key]]));
      const result = base
        ? await api('/profiles/' + encoded(base.id), 'PATCH', { ...payload, revision: base.revision })
        : await api('/profiles', 'POST', { ...payload, customShelfId });
      onSaved(result);
    } catch (problem) { setError(problem); }
    finally { setBusy(false); }
  }

  async function loadLatest() {
    setError(null);
    setBusy(true);
    try {
      const latest = await api('/profiles/' + encoded(base.id));
      setBase(latest);
      setDraft(profileDraft(latest));
    } catch (problem) { setError(problem); }
    finally { setBusy(false); }
  }

  const title = base ? '编辑角色' : '新建角色';
  const changed = !base || Object.keys(emptyProfile()).some((key) => JSON.stringify(base[key]) !== JSON.stringify(draft[key]));
  const selectedHosts = data.harnesses.filter(({ enabled, id }) => enabled || draft.harnessIds.includes(id));
  const missingHosts = draft.harnessIds.filter((id) => !harnesses.has(id));
  return <Overlay title={title} subtitle={base?.name} drawer busy={busy} onClose={onClose}
    icon={<TypeIcon type="agent" size={42} />}
    footer={<><Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" icon="save" form="profile-editor" type="submit"
        busy={busy} disabled={!changed || !draft.name.trim()}>保存角色</Button></>}>
    <form className="form-stack profile-editor" id="profile-editor" onSubmit={save}>
      {error && <><RequestFailure error={error} title="角色尚未保存" />
        {base && error.code === 'revision_conflict' && <Button icon="refresh" onClick={loadLatest}>加载最新版本</Button>}
      </>}
      <Field label="角色名称"><input value={draft.name} maxLength={140} onChange={(event) => update('name', event.target.value)} required /></Field>
      <Field label="角色说明"><textarea value={draft.description} maxLength={4000} rows={3}
        onChange={(event) => update('description', event.target.value)} /></Field>
      <div className="field"><span>用途</span><PurposeChooser values={draft.purposes} onChange={v=>update('purposes',v)}/></div>
      <section className="profile-field-group">
        <Field label="Soul 人格">
          <select aria-label="Soul 人格" value={draft.soulId ?? ''} onChange={(event) => update('soulId', event.target.value || null)}>
            <option value="">选择人格或保持为空</option>
            {draft.soulId && !options.soulId.some(({ id }) => id === draft.soulId) && <option value={draft.soulId}>已不可用</option>}
            {options.soulId.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}{!asset.enabled ? '（已停用）' : ''}</option>)}
          </select>
        </Field>
        {selectedSoul && <RefLink asset={selectedSoul} id={selectedSoul.id} onAsset={onAsset} />}
      </section>
      {[
        ['ruleIds', '常驻规则'], ['promptIds', '任务提示词'], ['toolIds', '工具'], ['memoryIds', '记忆'],
      ].map(([key, label]) => <ReferencePicker key={key} label={label} options={options[key]} value={draft[key]}
        assets={assets} onChange={(value) => update(key, value)} onAsset={onAsset} />)}
      <fieldset className="profile-harnesses"><legend>关联的记忆库与知识库</legend>
        {(data.books||[]).map(b=><label key={b.id} className="check-row"><input type="checkbox" checked={draft.bookIds.includes(b.id)}
          onChange={e=>update('bookIds',e.target.checked?[...draft.bookIds,b.id]:draft.bookIds.filter(k=>k!==b.id))}/>{b.name}</label>)}
        {draft.bookIds.filter(id=>!data.books?.some(b=>b.id===id)).map(id=><label key={id} className="check-row"><input type="checkbox" checked
          onChange={()=>update('bookIds',draft.bookIds.filter(key=>key!==id))}/>已不可用 · {id}</label>)}
        {!(data.books||[]).length&&<small>可在「知识、记忆与验证」中创建库。</small>}</fieldset>
      <fieldset className="profile-harnesses">
        <legend>角色可见范围</legend>
        <p>未选择 Harness 时，角色仅在工作台可见。引用资产继续使用各自的访问权限。</p>
        {selectedHosts.map((host) => <label className="check-row" key={host.id}>
          <input type="checkbox" checked={draft.harnessIds.includes(host.id)} onChange={(event) => {
            update('harnessIds', event.target.checked ? [...draft.harnessIds, host.id] : draft.harnessIds.filter((id) => id !== host.id));
          }} disabled={!draft.harnessIds.includes(host.id) && (!host.enabled || draft.harnessIds.length >= referenceLimit)} />
          {host.name}{!host.enabled ? '（已停用）' : ''}
        </label>)}
        {missingHosts.map((id) => <label className="check-row" key={id}>
          <input type="checkbox" checked onChange={() => update('harnessIds', draft.harnessIds.filter((entry) => entry !== id))} />
          已不可用的 Harness
        </label>)}
        {!selectedHosts.length && !missingHosts.length && <small>暂无可用的 Harness。</small>}
        {!!draft.harnessIds.length && blocked && <small>有引用已停用、不可用或未授权给所选 Harness。</small>}
      </fieldset>
    </form>
  </Overlay>;
}

function ProfileRow({ profile, assets, archived, onEdit, onArchive, onRestore, busy }) {
  const summary = [];
  if (profile.soulId) summary.push('Soul ' + (assets.get(profile.soulId)?.name ?? '已不可用'));
  if (profile.ruleIds.length) summary.push(profile.ruleIds.length + ' 条规则');
  if (profile.promptIds.length) summary.push(profile.promptIds.length + ' 条提示词');
  if (profile.toolIds.length) summary.push(profile.toolIds.length + ' 个工具');
  if (profile.memoryIds.length) summary.push(profile.memoryIds.length + ' 条记忆');
  const content = <><TypeIcon type="agent" size={44} /><div className="profile-row-copy">
    <strong>{profile.name}</strong>
    {profile.description && <p>{profile.description}</p>}
    <small>{[...summary, profile.harnessIds.length ? profile.harnessIds.length + ' 个 Harness' : '仅工作台'].join(' · ')}</small>
  </div></>;
  return <article className="profile-row">
    {archived ? <div className="profile-row-main">{content}</div> :
      <button type="button" className="profile-row-main" onClick={onEdit} aria-label={'编辑 ' + profile.name}>
        {content}<Icon name="chevron" size={17} />
      </button>}
    {archived ? <Button icon="archive" busy={busy} onClick={onRestore} aria-label={'恢复 ' + profile.name}>恢复</Button> :
      <IconButton icon="archive" label={'归档 ' + profile.name} onClick={onArchive} />}
  </article>;
}

export function ProfilesScreen({ data, onAsset, toast }) {
  const [list, setList] = useState(null);
  const [archived, setArchived] = useState(false);
  const [editor, setEditor] = useState(null);
  const [archivePrompt, setArchivePrompt] = useState(null);
  const [busy, setBusy] = useState('');
  const [pageError, setPageError] = useState(null);
  const [archiveError, setArchiveError] = useState(null);
  const [reloadCount, setReloadCount] = useState(0);
  const assets = new Map(data.assets.map((item) => [item.id, item]));

  useEffect(() => {
    const controller = new AbortController();
    setPageError(null);
    setList(null);
    api('/profiles' + (archived ? '?archived=true' : ''), 'GET', undefined, { signal: controller.signal })
      .then((rows) => { if (!controller.signal.aborted) setList(rows); })
      .catch((problem) => { if (!controller.signal.aborted) setPageError(problem); });
    return () => controller.abort();
  }, [archived, reloadCount]);

  function refresh() {
    setReloadCount((count) => count + 1);
  }

  async function move(profile, archiveIt) {
    setArchiveError(null);
    setPageError(null);
    setBusy(profile.id);
    try {
      await api('/profiles/' + encoded(profile.id), 'PATCH', { revision: profile.revision, archived: archiveIt });
      setArchivePrompt(null);
      refresh();
      toast(archiveIt ? '角色已归档' : '角色已恢复');
    } catch (problem) {
      (archiveIt ? setArchiveError : setPageError)(problem);
    } finally { setBusy(''); }
  }

  return <div className="workspace profiles-page" data-enter>
    <div className="page-heading">
      <div><h1>角色配置</h1><p>为 Agent 组合人格、规则、工具和记忆。</p></div>
      <Button icon="plus" variant="primary" onClick={() => setEditor({})}>新建角色</Button>
    </div>
    <div className="profile-filters" role="group" aria-label="角色状态">
      <Button aria-pressed={!archived} variant={archived ? 'default' : 'primary'} onClick={() => setArchived(false)}>在用角色</Button>
      <Button aria-pressed={archived} variant={archived ? 'primary' : 'default'} onClick={() => setArchived(true)}>已归档</Button>
    </div>
    {pageError && <RequestFailure error={pageError} title="角色列表需要刷新" onRetry={refresh} />}
    {!list && !pageError && <div role="status" className="loading-inline"><Icon name="loading" className="spin" />正在读取角色</div>}
    {list?.length === 0 && <Blank icon={archived ? 'archive' : 'bot'} title={archived ? '暂无归档角色' : '还没有角色配置'} />}
    {!!list?.length && <div className="profile-list">
      {list.map((profile) => <ProfileRow key={profile.id} profile={profile} assets={assets}
        archived={archived} busy={busy === profile.id} onEdit={() => setEditor({ profile })}
        onArchive={() => { setArchiveError(null); setArchivePrompt(profile); }} onRestore={() => move(profile, false)} />)}
    </div>}
    {editor && <ProfileEditor profile={editor.profile} data={data} onAsset={onAsset} onClose={() => setEditor(null)}
      onSaved={(profile) => {
        setEditor(null);
        if (profile.archived !== archived) setArchived(profile.archived);
        refresh();
        toast('角色已保存');
      }} />}
    {archivePrompt && <Overlay title="归档角色" subtitle={archivePrompt.name} busy={Boolean(busy)} onClose={() => setArchivePrompt(null)}
      footer={<><Button onClick={() => setArchivePrompt(null)} disabled={Boolean(busy)}>取消</Button>
        <Button icon="archive" onClick={() => move(archivePrompt, true)} busy={busy === archivePrompt.id}>归档角色</Button></>}>
      <div className="form-stack">
        <p>归档后的角色可在已归档中恢复。引用的 Soul、规则和记忆继续由工具库管理。</p>
        {archiveError && <RequestFailure error={archiveError} title="角色归档失败" onRetry={archiveError.code === 'revision_conflict' ? () => {
          setArchivePrompt(null);
          refresh();
        } : undefined} />}
      </div>
    </Overlay>}
  </div>;
}
