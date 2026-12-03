import React, { useState } from 'react';
import { Button, Icon, Notice } from './components.jsx';

export const usageLabels = { independent: '独立可用', dependent: '依附项', unknown: '待核实' };

export function UsagePanel({ asset, data, onSave, onProvider }) {
  const info = asset.usage;
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState('auto');
  const [parents, setParents] = useState([]);
  const [reason, setReason] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingPin, setPendingPin] = useState(null);
  const [error, setError] = useState('');
  if (!info) return null;
  const options = [...data.assets.filter((row) => row.id !== asset.id), ...data.flows.map((row) => ({
    id: 'flow:' + row.id, name: row.name + ' · 工作流',
  }))];
  function edit() {
    setChoice(info.manual ? info.mode : 'auto');
    setParents(info.providers.map((p) => p.id)); setReason(info.manual ? info.reason : '');
    setError(''); setFilter(''); setEditing(true);
  }
  async function save(fields) {
    setBusy(true); setError('');
    try { await onSave(fields); setEditing(false); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); setPendingPin(null); }
  }
  return <section className="asset-detail-section usage-panel" aria-label="独立性与提供方">
    <div className="pane-title"><h3>独立性与提供方</h3>
      {!editing && <Button icon="pencil" onClick={edit}>调整判定</Button>}</div>
    {!editing ? <>
      <div className="usage-summary"><strong>{usageLabels[info.mode]}</strong><small>{info.manual ? '人工确认' : '自动判断'}</small>
        {info.mode === 'dependent' && !info.ready && <span className="usage-warning">提供方不可用</span>}</div>
      <p>{info.reason}</p>
      {info.conflict && <Notice title="上游依据已变化">当前沿用人工判定。自动判断为{usageLabels[info.suggested.mode]}，可在调整判定时复核。</Notice>}
      {!!info.providers.length && <ul className="relation-providers">{info.providers.map((p) => <li key={p.id}>
        <button className="text-button" disabled={p.archived || p.missing} onClick={() => onProvider(p)}>{p.name}<Icon name="chevron" size={13} /></button>
        <small>{p.ready ? '可用' : '不可用'}</small></li>)}</ul>}
      {info.mode !== 'independent' && <label className="check-row"><input type="checkbox" checked={pendingPin ?? info.pinned} disabled={busy}
        onChange={(event) => { setPendingPin(event.target.checked); void save({ usagePinned: event.target.checked }); }} />在默认列表固定显示</label>}
    </> : <div className="form-stack">
      <label className="field"><span>判定方式</span><select value={choice} onChange={(e) => setChoice(e.target.value)}>
        <option value="auto">使用自动判断 · {usageLabels[info.suggested.mode]}</option>
        {Object.entries(usageLabels).map(([key,value]) => <option key={key} value={key}>{value}</option>)}</select></label>
      {choice === 'auto' ? <p>{info.suggested.reason}</p> : <>
        <label className="field"><span>判定依据</span><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="记录独立用法或所需的父工具" /></label>
        <details className="usage-picker" open={choice === 'dependent' || undefined}><summary>提供方 · {parents.length} 项</summary>
          <input aria-label="查找提供方" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="查找工具或工作流" />
          <div className="resource-picker-list">{options.filter((p) => p.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())).map((p) =>
            <label className="check-row" key={p.id}><input type="checkbox" checked={parents.includes(p.id)}
              onChange={(e) => setParents(e.target.checked ? [...parents,p.id] : parents.filter((id) => id !== p.id))} />{p.name}</label>)}</div>
        </details></>}
      <div className="align-end wrap-actions"><Button disabled={busy} onClick={() => setEditing(false)}>取消</Button>
        <Button icon="save" busy={busy} variant="primary" onClick={() => save({ usageChoice: choice === 'auto' ? null : { mode:choice, providers:parents, reason } })}>保存判定</Button></div>
    </div>}
    {error && <Notice variant="error">{error}</Notice>}
  </section>;
}
