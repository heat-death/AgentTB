import React, { useState } from 'react';
import { Blank, Button, Field, Icon, Notice, Overlay, Segments, Status, Switch, TypeIcon } from './components.jsx';
import { api, encoded, safeCopy } from './api.js';
import { typeLabel } from '../shared/catalog.mjs';

const planLabels = { add: '将添加', update: '将更新', detach: '将撤回', conflict: '有本地冲突', current: '已同步', failed: '失败' };
const newProfile = { name: '', kind: 'custom', mode: 'sandbox', root: '', enabled: true, autoSync: false };

export function HarnessScreen({ data, reload, toast }) {
  const [tab, chooseTab] = useState('targets');
  const [profiles, setProfiles] = useState(null);
  const [probed, setProbed] = useState(null);
  const [inventory, setInventory] = useState(null);
  const [form, setForm] = useState(null);
  const [connect, setConnection] = useState(null);
  const [plan, setPlan] = useState(null);
  const [details, setDetails] = useState(null);
  const [current, setCurrent] = useState('');
  const [working, setWorking] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const active = data.harnesses.find((item) => item.id === current);

  async function action(task, id, item) {
    setWorking(task);
    setError('');
    const target = '/harnesses/' + encoded(id);
    try {
      switch (task) {
        case 'scan': setProbed(await api('/harnesses/detect')); break;
        case 'inventory': {
          setQuery('');
          setInventory({ target: item, items: await api(target + '/inventory') }); break;
        }
        case 'adopt': {
          const imported = await api(target + '/import', 'POST', { inventoryId: item.id });
          toast('已导入 ' + imported.assets.length + ' 项');
          await reload(); break;
        }
        case 'save': {
          const existing = data.harnesses.some((entry) => entry.id === form.id);
          await api(existing ? '/harnesses/' + encoded(form.id) : '/harnesses', existing ? 'PATCH' : 'POST', form);
          setForm(null);
          await reload();
          chooseTab('targets');
          toast(existing ? '已保存接入目标' : '已添加接入目标'); break;
        }
        case 'preview': {
          setCurrent(id);
          setPlan(await api(target + '/plan'));
          setDetails(null); break;
        }
        case 'sync': {
          setDetails(await api(target + '/sync', 'POST', {}));
          setPlan(await api(target + '/plan'));
          toast('同步流程已结束，结果已记录');
          break;
        }
        case 'credential': {
          setConnection(await api(target + '/credential', 'POST', {})); break;
        }
        case 'copy': {
          await safeCopy(item);
          toast('已复制配置'); break;
        }
      }
    } catch (error) {
      setError(error.message);
    } finally {
      setWorking('');
    }
  }
  const busy = Boolean(working);
  const detected = probed?.filter((profile) => profile.found) ?? [];
  return <div className="workspace" data-enter>
    <div className="page-heading">
      <div><h1>Harness 接入</h1><p>导入已有资源，设置客户端权限并预览本地同步。</p></div>
      <div className="heading-actions">
        <Button icon="search" onClick={() => { chooseTab('detect'); void action('scan'); }} busy={working === 'scan'}>扫描本机</Button>
        <Button variant="primary" icon="plus" onClick={() => setForm(newProfile)}>添加目标</Button>
      </div>
    </div>
    {error && !form && !inventory && !plan && !connect && <Notice variant="error">{error}</Notice>}
    <Segments tabs={[{ id: 'targets', label: '接入目标', icon: 'plug' }, { id: 'detect', label: '本机发现', icon: 'search' }]}
      value={tab} onChange={(value) => { chooseTab(value); if (value === 'detect' && !probed) void action('scan'); }} label="Harness 视图" />
    {tab === 'targets' && <div className="tab-content">
      <Notice title="同步目标">默认同步到库内的隔离工作区。自定义目录的同步预览会列出每项变更和本地冲突。</Notice>
      {!data.harnesses.length ? <Blank icon="plug" title="还没有接入目标"
        description="可以先添加一个隔离目标，核对 Skills 副本和 MCP 接入配置。"
        action={<Button icon="plus" onClick={() => setForm(newProfile)}>添加 Harness 目标</Button>} /> :
        <div className="harness-grid">
          {data.harnesses.map((entry) => <article className="harness-card" key={entry.id}>
            <div className="harness-head"><span className="type-icon tone-teal" style={{ '--tile-size': 42 }}><Icon name="plug" size={20} /></span>
              <div><h2>{entry.name}</h2><small>{entry.mode === 'sandbox' ? '隔离工作区' : '自定义目录'} · {entry.id}</small></div>
              <Status status={entry.enabled ? 'current' : 'skipped'} text={entry.enabled ? '已启用' : '已停用'} />
            </div>
            {entry.root && <p className="monospace wrap-path">{entry.root}</p>}
            <div className="wrap-actions">
              <Button icon="eye" onClick={() => action('preview', entry.id)} busy={current === entry.id && working === 'preview'}>同步预览</Button>
              <Button icon="braces" onClick={() => action('credential', entry.id)} busy={working === 'credential'} disabled={!entry.enabled}>生成 MCP 配置</Button>
              <Button icon="settings" onClick={() => setForm({ ...entry })}>编辑</Button>
            </div>
          </article>)}
        </div>}
    </div>}
    {tab === 'detect' && <div className="tab-content">
      <Notice title="只读发现">检查已知配置和技能目录。你可以把选中的条目复制进 AgentTB。</Notice>
      {working === 'scan' && <div className="loading-inline"><Icon name="loading" className="spin" />正在扫描支持的目录</div>}
      {probed && <p className="muted-small">已发现 {detected.length} 个可读取的 Harness 位置。</p>}
      <div className="harness-grid">
        {detected.map((entry) => <article className="harness-card" key={entry.id}>
          <div className="harness-head"><span className="type-icon tone-blue" style={{ '--tile-size': 42 }}><Icon name="laptop" size={20} /></span>
            <div><h2>{entry.name}</h2><small>{entry.skillDirs.length} 个技能目录 · {entry.configs.length} 个配置文件</small></div>
            <Status status="current" text="已发现" />
          </div>
          <div className="wrap-actions">
            <Button icon="folder-input" onClick={() => action('inventory', entry.id, entry)} busy={working === 'inventory'}>查看已有工具</Button>
            {!data.harnesses.some((item) => item.id === entry.id) && <Button icon="plus"
              onClick={() => setForm({ ...newProfile, id: entry.id, name: entry.name, kind: entry.id })}>登记隔离接入</Button>}
          </div>
        </article>)}
      </div>
      {probed && !detected.length && <Blank icon="search" title="未找到已知配置目录" description="可以手动添加自研 Harness 或一个本地目录。" />}
    </div>}
    {form && <Overlay title="接入目标" subtitle="CLI 与 MCP 可使用独立的客户端身份" onClose={() => setForm(null)} busy={working === 'save'}
      footer={<><Button onClick={() => setForm(null)}>取消</Button><Button icon="save" variant="primary" onClick={() => action('save')} busy={working === 'save'}>保存目标</Button></>}>
      <div className="form-stack">
        <Field label="Harness 名称"><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如 本地视频 Agent" /></Field>
        <Field label="目标模式"><select value={form.mode} onChange={(event) => setForm({ ...form, mode: event.target.value })}>
          <option value="sandbox">AgentTB 库内的隔离工作区</option><option value="directory">已存在的自定义工作区目录</option>
        </select></Field>
        {form.mode === 'directory' && <Field label="目标工作区" hint="同步写入目标 workspace 下的 skills。先查看同步预览。">
          <input value={form.root} onChange={(event) => setForm({ ...form, root: event.target.value })} placeholder={'D:\\AgentWorkspaces\\MyAgent'} /></Field>}
        <div className="setting-row"><div><strong>启用客户端</strong><p>控制其 MCP 凭据和可用工具。</p></div>
          <Switch checked={form.enabled} label="启用客户端" onChange={(enabled) => setForm({ ...form, enabled })} /></div>
        <div className="setting-row"><div><strong>参与本地自动同步</strong><p>需在设置中启用本地自动同步。</p></div>
          <Switch checked={form.autoSync} label="参与本地自动同步" onChange={(autoSync) => setForm({ ...form, autoSync })} /></div>
        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}
    {inventory && <Overlay drawer title={inventory.target.name + ' 的已有工具'} subtitle="选择要复制进本地库的条目" onClose={() => setInventory(null)}>
      <div className="form-stack">
        <input aria-label="搜索已有工具" placeholder="筛选已有工具" value={query} onChange={(event) => setQuery(event.target.value)} />
        {inventory.items.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase())).map((item) =>
          <div className="archive-row" key={item.id}><TypeIcon size={34} type={item.type} /><div><strong>{item.name}</strong><small>{typeLabel(item.type)}</small></div>
            <Button icon="download" disabled={busy} onClick={() => action('adopt', inventory.target.id, item)}>导入</Button>
          </div>)}
        {!inventory.items.length && <Blank icon="folder" title="此处暂无可导入条目" />}
        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}
    {connect && <Overlay drawer title="MCP 接入配置" subtitle={connect.name} onClose={() => setConnection(null)}>
      <div className="form-stack">
        <Notice>将所用格式合并到相应客户端的 MCP 配置。此处显示的令牌属于当前目标，重新生成会替换它。</Notice>
        <div className="pane-title"><h3>JSON</h3><Button icon="copy" onClick={() => action('copy', null, connect.json)}>复制 JSON</Button></div>
        <pre className="code-block">{connect.json}</pre>
        <div className="pane-title"><h3>TOML（Codex）</h3><Button icon="copy" onClick={() => action('copy', null, connect.toml)}>复制 TOML</Button></div>
        <pre className="code-block">{connect.toml}</pre>
        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}
    {plan && <Overlay drawer title="同步预览" subtitle={active?.name || plan.profile.name} onClose={() => { setPlan(null); setDetails(null); }}
      footer={<Button icon="refresh" variant="primary" busy={working === 'sync'} onClick={() => action('sync', plan.profile.id)}>应用同步</Button>}>
      <div className="form-stack">
        <p className="monospace wrap-path">{plan.destination.skills}</p>
        <div className="plan-list">
          {(details?.results ?? plan.actions).map((item) => <div className="inline-result" key={item.id}>
            <div><strong>{item.title}</strong>{item.reason && <small>{item.reason}</small>}</div>
            <Status status={item.action === 'current' ? 'current' : ['conflict', 'failed'].includes(item.action) ? 'failed' : 'queued'}
              text={planLabels[item.action]} /></div>)}
        </div>
        {!plan.actions.length && <Blank icon="files" title="没有需要同步的 Skills" />}
        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}
  </div>;
}
