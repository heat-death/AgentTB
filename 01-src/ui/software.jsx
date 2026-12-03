import React, { useEffect, useState } from 'react';
import { Blank, Button, Field, Icon, Notice, Overlay, Status, TypeIcon } from './components.jsx';
import { api, encoded } from './api.js';
import { AuthorConnection } from './author-connection.jsx';
import { typeLabel } from '../shared/catalog.mjs';

const empty = { rows: [], notices: [] };
const installedLabel = (item) => item.system ? '系统自带' : item.enabled === false ? '已停用' :
  item.enabled === true ? '已启用' : item.installed ? '已安装' : '本地文件';
const hostIcons = { codex: 'terminal', claude: 'sparkles', hermes: 'workflow', deepseek: 'layers', devin: 'code', obsidian: 'book' };

export function SoftwareScreen({ reload, toast, onAsset }) {
  const [hosts, setHosts] = useState(null);
  const [selected, select] = useState('');
  const [loaded, setLoaded] = useState(null);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [projectInput, setProjectInput] = useState('');
  const [memory, setMemory] = useState(null);
  const [entry,setEntry]=useState(null);
  const [authorConnection, setAuthorConnection] = useState(false);
  const host = hosts?.find((item) => item.id === selected);
  const library = host?.id === 'obsidian';
  const inventory = loaded?.id === selected && loaded?.project === project ? loaded.value : null;
  const { rows, notices } = inventory ?? empty;
  const types = [...new Set(rows.map((item) => item.type))];
  const filtered = rows.filter((item) => (!filter || item.type === filter) &&
    [item.name, item.scope, item.version, typeLabel(item.type)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const resource = '/software/' + encoded(selected);

  async function loadHosts(requestOptions) {
    const next = await api('/software', 'GET', undefined, requestOptions);
    setHosts(next);
    select((old) => old || next.find((item) => item.found && item.id !== 'obsidian')?.id || next[0]?.id || '');
  }

  async function loadInventory(id, path, requestOptions) {
    const value = await api('/software/' + encoded(id) + '/installed?' + new URLSearchParams({ project: path }),
      'GET', undefined, requestOptions);
    setLoaded({ id, project: path, value });
  }

  useEffect(() => {
    const controller = new AbortController();
    loadHosts({ signal: controller.signal }).catch((problem) => {
      if (!controller.signal.aborted) setError(problem.message);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    loadInventory(selected, project, { signal: controller.signal }).catch((problem) => {
      if (!controller.signal.aborted) {
        setError(problem.message);
        setLoaded({ id: selected, project, value: empty });
      }
    });
    return () => controller.abort();
  }, [selected, project]);

  useEffect(()=>{
    if(selected!=='codex' || !host?.connected) return;
    const controller=new AbortController();
    api('/software/codex/entry','GET',undefined,{signal:controller.signal}).then(setEntry).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[selected,host?.connected]);

  function switchHost(id) {
    if (id === selected) return;
    select(id);
    setFilter('');
    setQuery('');
    setProject('');
    setProjectInput('');
    setError('');
    setReport(null);
  }

  async function action(task, ids) {
    setWorking(task);
    setError('');
    setReport(null);
    try {
      if (task === 'refresh') {
        await Promise.all([loadHosts(), selected ? loadInventory(selected, project) : Promise.resolve()]);
      } else if (task === 'connect' || task === 'test') {
        const next = await api(resource + '/' + task, 'POST', task === 'connect' ? { autoShare: true, entry:selected==='codex' } : {});
        setHosts((previous) => previous.map((item) => item.id === next.id ? next : item));
        if (task === 'connect') {
          await reload();
          await loadInventory(selected, project);
          if(next.entry)setEntry(next.entry);
          if(next.entryError)setError('工具箱已连接，点名入口待登记。'+next.entryError);
          toast('已写入本机配置。重新打开 ' + host.name + ' 后即可使用。');
        } else toast('AgentTB MCP 调用成功');
      } else if (task === 'entry') {
        const value=await api(resource+'/entry','POST',{}); setEntry(value);
        toast(value.slashConflict?'插件已登记，现有同名快捷命令已保留':'已启用 AgentTB 点名入口');
      } else if (task === 'auto-share') {
        const result = await api(resource + '/auto-share', 'POST', { enabled: !host.autoShare });
        await Promise.all([loadHosts(), loadInventory(selected, project)]);
        toast(result.enabled ? '已共享 ' + result.shared + ' 个 Skill' + (result.skipped ? '，跳过 ' + result.skipped + ' 项' : '') : '已关闭自动共享');
      } else if (task === 'memory') {
        await api(resource + '/memory', 'POST', memory);
        await reload();
        setMemory(null);
        toast('已保存为只读 Memory');
      } else {
        const { results } = await api(resource + '/import', 'POST', { ids, project });
        setReport(results);
        await Promise.all([reload(), loadInventory(selected, project)]);
      }
    } catch (problem) {
      setError(problem.message);
    } finally { setWorking(''); }
  }

  const busy = Boolean(working);
  const failures = report?.filter((result) => result.status === 'failed') ?? [];
  const reportLine = report && ['新增 ' + report.filter((item) => item.status === 'imported').length,
    '合并来源 ' + report.filter((item) => item.status === 'reused').length,
    ...(failures.length ? ['失败 ' + failures.length] : [])].join(' · ');

  return <div className="workspace software-screen" data-enter>
    <div className="page-heading">
      <div><h1>软件接入</h1><p>查看各软件的本机工具，接入同一个工具箱。</p></div>
      <div className="heading-actions">
        <Button icon="refresh" onClick={() => action('refresh')} disabled={busy} busy={working === 'refresh'}>刷新发现</Button>
        <Button icon="plug" onClick={() => setAuthorConnection(true)}>通用接入</Button>
      </div>
    </div>
    {hosts && <div className="software-tabs" role="group" aria-label="本机软件">
      {hosts.map((item) => <button key={item.id} type="button" aria-pressed={selected === item.id} disabled={busy}
        onClick={() => switchHost(item.id)}>
        <Icon name={hostIcons[item.id]} size={17} /><span>{item.name}</span>
        <span className={'software-dot' + (item.connected ? ' active' : '')} title={item.status} aria-label={item.status} />
      </button>)}
    </div>}
    {error && !memory && <Notice variant="error">{error}</Notice>}
    {!hosts && !error && <div className="loading-inline"><Icon name="loading" className="spin" />正在发现本机软件</div>}
    {host && <div className="software-panel">
      <div className="software-head">
        <div>
          <h2>{host.name}</h2>
          <small>{library ? (host.found ? '已找到本机笔记库' : '未找到本机笔记库') : host.status}</small>
        </div>
        <div className="wrap-actions">
          {!library && (host.connected ?
            <Button icon="terminal" disabled={busy} busy={working === 'test'} onClick={() => action('test')}>测试调用</Button> :
            <Button variant="primary" icon="plug" disabled={busy || !host.canConnect || Boolean(host.problem)}
              busy={working === 'connect'} onClick={() => action('connect')}>接入工具箱</Button>)}
          {host.id==='codex' && host.connected && <Button icon="plug" disabled={busy} busy={working==='entry'}
            onClick={()=>action('entry')}>{entry?.plugin?'核对点名入口':'启用点名入口'}</Button>}
          {host.connected && host.autoShare !== undefined && <Button icon="link" busy={working === 'auto-share'}
            disabled={busy} onClick={() => action('auto-share')}>{host.autoShare ? '关闭 Skill 自动共享' : '开启 Skill 自动共享'}</Button>}
          {library && <Button icon="book" disabled={busy || !host.found}
            onClick={() => { setError(''); setMemory({ path: '', scope: '' }); }}>添加 Memory</Button>}
        </div>
      </div>
      {host.id==='codex' && entry?.plugin && <p className="muted-small">可直接说任务，也可输入 $agenttb:agenttb，或在 /skills 中选择 AgentTB。{entry.slash && '命令行也可输入 /prompts:agenttb 和任务。'}</p>}
      {!library && host.problem && <Notice variant="error">{host.problem}</Notice>}
      <details className="software-settings">
        <summary>{library ? '笔记库位置' : '接入位置与项目范围'}</summary>
        <code>{host.configPath}</code>
        {!library && <form className="inline-form" onSubmit={(event) => {
          event.preventDefault();
          setError('');
          setReport(null);
          setProject(projectInput.trim());
        }}>
          <input aria-label="项目绝对路径" value={projectInput} placeholder="项目绝对路径（可选）"
            onChange={(event) => setProjectInput(event.target.value)} />
          <Button type="submit" disabled={busy}>查看项目</Button>
        </form>}
      </details>
      <div className="software-section-heading">
        <div><h3>{library ? '可导入文件' : '已安装'}</h3>{inventory && <small>{rows.length} 项</small>}</div>
        <Button icon="folder-input" disabled={busy || !rows.length}
          busy={working === 'all'} onClick={() => action('all')}>全部导入</Button>
      </div>
      {!!notices.length && <Notice variant="error">{notices.join(' · ')}</Notice>}
      {report && <Notice variant={failures.length ? 'error' : 'info'}>
        {reportLine}
        {!!failures.length && <ul>{failures.map((failure) => <li key={failure.id}>{failure.name} · {failure.reason}</li>)}</ul>}
      </Notice>}
      {!inventory && <div className="loading-inline"><Icon name="loading" className="spin" />正在读取本机清单</div>}
      {inventory && !rows.length && <Blank title={library ? '暂无可导入的自研文件' : '未发现可读取的本机条目'} icon="files" />}
      {!!rows.length && <>
        <div className="software-filters">
          <input type="search" aria-label="搜索本机条目" placeholder={library ? '搜索本机文件' : '搜索已安装工具'} value={query}
            onChange={(event) => setQuery(event.target.value)} />
          <select aria-label="本机条目类型" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">全部类型</option>
            {types.map((type) => <option key={type} value={type}>{typeLabel(type)}</option>)}
          </select>
        </div>
        {!filtered.length && <Blank title="没有匹配条目" icon="search" />}
        <ul className="software-list">
          {filtered.map((item) => <li key={item.id}>
            <TypeIcon type={item.type} size={36} />
            <div className="software-info">
              <strong>{item.name}</strong>
              <small>{[item.subtype === 'playbook' ? 'Playbook' : typeLabel(item.type), item.scope,
                item.version, item.trigger, item.payloadKind === 'metadata' ? '配置摘要' : ''].filter(Boolean).join(' · ')}</small>
            </div>
            <Status status={item.enabled === false ? 'skipped' : 'current'} text={installedLabel(item)} />
            {item.assetId ? <Button icon="arrow" onClick={() => onAsset(item.assetId)}>在工具箱</Button> :
              <Button icon="download" disabled={busy} busy={working === item.id}
                onClick={() => action(item.id, [item.id])}>导入</Button>}
          </li>)}
        </ul>
      </>}
    </div>}
    {authorConnection && <AuthorConnection onClose={() => setAuthorConnection(false)} reload={reload} toast={toast} />}
    {memory && <Overlay title="添加 Memory" subtitle="选择一篇 Obsidian 笔记作为只读参考" busy={busy}
      onClose={() => { setMemory(null); setError(''); }}
      footer={<><Button onClick={() => setMemory(null)} disabled={busy}>取消</Button>
        <Button icon="plus" variant="primary" busy={working === 'memory'} disabled={!memory.path.trim()}
          onClick={() => action('memory')}>添加参考</Button></>}>
      <div className="form-stack">
        <Field label="Markdown 绝对路径"><input value={memory.path} onChange={(event) => setMemory({ ...memory, path: event.target.value })} /></Field>
        <Field label="项目或用途"><input value={memory.scope} onChange={(event) => setMemory({ ...memory, scope: event.target.value })} placeholder="个人资料" /></Field>
        <p className="muted-small">默认仅本地工作台可读。</p>
        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}
  </div>;
}
