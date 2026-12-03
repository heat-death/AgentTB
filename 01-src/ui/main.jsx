import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './style.css';
import './workspace.css';
import './panels.css';
import './canvas.css';
import './refinement.css';
import './app-polish.css';
import { catalogTaxonomy, collectionFor, importTypeFor, VERSION } from '../shared/catalog.mjs';
import { api, encoded } from './api.js';
import { Blank, Brand, Button, Icon, Overlay, TypeIcon } from './components.jsx';
import { ErrorCenter, RequestFailure } from './request-failure.jsx';
import { OperationProgressProvider } from './operation-progress.jsx';
import { LibraryScreen, Sidebar, Topbar } from './library.jsx';
import { ImportDialog } from './import.jsx';
import { AssetDrawer } from './assets.jsx';
import { FlowEditor, FlowGallery, newGraph } from './flows.jsx';
import { ActivityScreen, RunDrawer } from './activity.jsx';
import { SourcesScreen } from './sources.jsx';
import { SoftwareScreen } from './software.jsx';
import { SettingsScreen } from './settings.jsx';
import { ProjectsScreen } from './projects.jsx';
import { TaxonomyContext } from './taxonomy.jsx';
import { CollectionRecordDialog } from './collection-records.jsx';

const keys = new Set(['library', 'flow', 'flows', 'activity', 'updates', 'harness', 'settings', 'profiles', 'projects']);
const initial = { version: VERSION, root: '', assets: [], flows: [], sources: [], settings: {}, harnesses: [], runs: [], profiles:[], books:[], entries:[], customShelves:[], shelfMembers:{} };
function locationRoute() {
  const parts = location.hash.slice(1).split('/');
  const view = keys.has(parts[0]) ? parts[0] : 'library';
  let key = '';
  try { key = decodeURIComponent(parts[1] || ''); } catch {}
  if(view==='profiles')return {view:'library',type:'config',child:'profile',id:''};
  const group=view==='library'?collectionFor(key):null;
  let sub='';try{sub=decodeURIComponent(parts[2]||'');}catch{}
  const child=group?.shelves.find(s=>s.id===(sub||key))?.id || (group && /^shelf_[a-z0-9_-]+$/i.test(sub) ? sub : key==='workflow'?'tools-flow':'');
  return { view, type:group?.id||'', child, id: ['flow', 'projects'].includes(view) ? key : '' };
}

function startSnapshot() {
  try { return localStorage.getItem('agenttb_view') || 'grid'; }
  catch { return 'grid'; }
}

function App() {
  const [data, setData] = useState(initial);
  const taxonomy = useMemo(() => catalogTaxonomy(data.customShelves), [data.customShelves]);
  const shelfById = taxonomy.byId;
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [route, setRoute] = useState(locationRoute);
  const [query, setQuery] = useState('');
  const [view, setView] = useState(startSnapshot);
  const [showMenu, setShowMenu] = useState(false);
  const [importing, setImporting] = useState(null);
  const [recordDialog,setRecordDialog]=useState(null);
  const [assetId, setAssetId] = useState('');
  const [assetMode, setAssetMode] = useState('view');
  const [runId, setRunId] = useState('');
  const [choosing, setChoosing] = useState(null);
  const [pending, setPending] = useState(null);
  const [message, setMessage] = useState(null);
  const searchRef = useRef(null);
  const main = useRef(null);
  const level = useRef(0);
  const toastTimer = useRef(null);

  const toast = useCallback((value, type = 'success') => {
    clearTimeout(toastTimer.current);
    setMessage({ value, type });
    toastTimer.current = setTimeout(() => setMessage(null), 3700);
  }, []);

  const reload = useCallback(async () => {
    const serial = ++level.current;
    try {
      const next = await api('/bootstrap');
      if (serial === level.current) {
        setData(next);
        setProblem('');
      }
      return next;
    } catch (error) {
      if (serial === level.current) setProblem(error);
      return null;
    } finally {
      if (serial === level.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const refreshList = (view) => {
      if (view === 'library' || view === 'flows' || view === 'profiles') void reload();
    };
    const focus = () => refreshList(locationRoute().view);
    const changes = () => {
      const next = locationRoute();
      setRoute(next);
      refreshList(next.view);
    };
    function shortcuts(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (document.querySelector('[aria-modal="true"], .sidebar-open')) return;
        searchRef.current?.focus();
      }
    }
    window.addEventListener('hashchange', changes);
    window.addEventListener('focus', focus);
    window.addEventListener('keydown', shortcuts);
    return () => {
      window.removeEventListener('hashchange', changes);
      window.removeEventListener('focus', focus);
      window.removeEventListener('keydown', shortcuts);
    };
  }, [reload]);
  useEffect(() => {
    if (main.current) main.current.scrollTop = 0;
    const title = route.view === 'library' ? collectionFor(route.type)?.label || '工具库' :
      { flow: '工作流', flows: 'Agent Workflow', profiles: '角色配置', projects: '精选开源项目', activity: '调用记录', updates: '来源与更新', settings: '设置与迁移', harness: '软件接入' }[route.view];
    document.title = 'AgentTB · ' + title;
  }, [route.view, route.type, route.id]);

  function navigate(page, parameter, preserveSearch = false, child = '') {
    if (!preserveSearch) setQuery('');
    location.hash = page + (parameter ? '/' + encoded(parameter) : '')+(child?'/'+encoded(child):'');
    setRoute(locationRoute());
    setShowMenu(false);
  }

  function switchView(next) {
    setView(next);
    try { localStorage.setItem('agenttb_view', next); } catch {}
  }

  function search(value) {
    setQuery(value);
    if (value && route.view !== 'library' && route.view !== 'projects') navigate('library', undefined, true);
  }

  function openImport(options = {}) {
    const collection=options.unscoped?'':options.collection || (route.view==='library'?route.type:'');
    const selected=shelfById[options.shelf || (collection && route.view==='library'?route.child:'')];
    if (selected?.archived) { toast('这个小类已停用，可在「管理小类」中恢复','error'); return; }
    if(collection && (selected?.entity || collection==='docs' && !selected && !options.method)) {
      const shelf=selected || shelfById['memory-book'];
      if(shelf.entity==='flow'&&options.method!=='manual'){navigate('flows');return;}
      setRecordDialog({mode:'add',shelf,sourceMode:shelf.entity==='book'&&options.method!=='manual'?'copy':undefined});return;
    }
    setImporting({ ...options, collection, ...(selected&&!selected.entity&&{shelf:selected.id,type:selected.type,subtype:selected.subtype}), uid:crypto.randomUUID() });
  }

  function enter() {
    if (route.view === 'projects') return;
    const text = query.trim();
    if (/^https:\/\/github\.com\//i.test(text)) openImport({ method: 'github', url: text, type: importTypeFor(route.type) });
    else if (route.view !== 'library') navigate('library', undefined, true);
  }

  function openAsset(id, mode = 'view') {
    setAssetMode(mode);
    setAssetId(id);
  }

  async function importSuccess(result) {
    await reload();
    setImporting(null);
    setQuery('');
    toast(result.reused ? '已定位库里现有来源' : '已导入 ' + result.assets.length + ' 项资源');
    if (result.assets.length === 1) openAsset(result.assets[0].id);
    else if (!assetId && route.view!=='library') navigate('library');
  }

  async function favorite(item) {
    try {
      await api('/assets/' + encoded(item.id), 'PATCH', { revision: item.revision, favorite: !item.favorite });
      await reload();
    } catch (error) { toast(error.message, 'error'); }
  }

  async function settings(change) {
    try {
      const next = await api('/settings', 'PATCH', change);
      setData((before) => ({ ...before, settings: next }));
      if (Object.hasOwn(change, 'offline')) toast(change.offline ? '离线模式已开启' : '外部来源访问已恢复');
      return next;
    } catch (error) {
      toast(error.message, 'error');
      throw error;
    }
  }

  async function createFrom(graph) {
    const { id, revision, ...content } = graph;
    const result = await api('/flows', 'POST', content);
    await reload();
    setImporting(null);
    setAssetId('');
    navigate('flow', result.id);
    toast('工作流已打开');
    return result;
  }

  function newFlow(asset, kind = 'tools') {
    const graph = newGraph(asset ? asset.name + ' 工作流' : kind === 'workflow' ? '未命名 Agent Workflow' : undefined, kind);
    if (asset) {
      graph.purposes = asset.purposes;
      const usable = Boolean(asset.runner);
      graph.nodes.splice(1, 0, {
        id: 'resource', type: usable ? 'tool' : 'asset', title: asset.name, position: { x: 285, y: 120 },
        config: usable ? { assetId: asset.id, args: { value: '{{previous}}' } } :
          { assetId: asset.id, path: '', format: ['media', 'audio', 'font', 'model3d'].includes(asset.type) ? 'path' : 'text' },
      });
      graph.nodes[2].position.x = 535;
      graph.edges = [
        { id: 'use', source: 'input', target: 'resource' },
        { id: 'result', source: 'resource', target: 'output' },
      ];
    }
    void createFrom(graph).catch((error) => toast(error.message, 'error'));
  }

  function addToFlow(asset, target) {
    setChoosing(null);
    setAssetId('');
    if (target) {
      setPending({ ...asset, flowId: target, serial: crypto.randomUUID() });
      navigate('flow', target);
    } else {
      newFlow(asset);
    }
  }

  const currentAsset = data.assets.find((item) => item.id === assetId);
  return <TaxonomyContext.Provider value={taxonomy}><div className="application">
    <a className="skip-link" href="#main-content" onClick={(event) => {
      event.preventDefault();
      main.current?.focus({ preventScroll: true });
    }}>跳到主内容</a>
    <Sidebar route={route} navigate={navigate} data={data} open={showMenu} close={() => setShowMenu(false)} count={data.assets.length} />
    <div className="main-column" inert={showMenu || undefined}>
      <Topbar projectMode={route.view === 'projects'} query={query} onQuery={search} searchRef={searchRef} onEnter={enter}
        openImport={() => openImport({ type: importTypeFor(route.type) })} openMenu={() => setShowMenu(true)}
        offline={data.settings.offline} onOffline={() => { void settings({ offline: !data.settings.offline }).catch(() => {}); }}
        diagnostics={<ErrorCenter />} onUpdates={() => navigate('updates')} />
      <main id="main-content" ref={main} className={'main-area' + (route.view === 'flow' ? ' main-board' : '')} tabIndex={-1}>
        {loading ? <div className="workspace loading-inline"><Icon name="loading" className="spin" />正在打开本地工具库</div> :
          problem && !data.root ? <div className="workspace"><RequestFailure error={problem} title="无法打开本地工具库" onRetry={reload} /></div> :
          <>
            {route.view === 'library' && <LibraryScreen key={route.type} data={data} type={route.type} childType={collectionFor(route.child,taxonomy.groups)?.id === route.type ? route.child : ''} onChild={id=>navigate('library',route.type,true,id)} query={query}
              onImport={openImport} onAsset={openAsset} onFavorite={favorite}
              view={view} setView={switchView} reload={reload} toast={toast} onRecord={setRecordDialog} navigate={navigate} />}
            {route.view === 'flows' && <FlowGallery data={data} onOpen={(id) => navigate('flow', id)} onNew={newFlow}
              onImportFlow={createFrom} onAsset={openAsset} onFavorite={favorite} onRunDetail={setRunId} reload={reload} toast={toast} />}
            {route.view === 'flow' && route.id && <FlowEditor key={route.id} id={route.id} data={data} onAsset={openAsset} onBack={() => navigate('flows')}
              reload={reload} toast={toast} pendingAsset={pending} clearPending={() => setPending(null)} onRunDetail={setRunId} />}
            {route.view === 'projects' && <ProjectsScreen data={data} query={query} focusId={route.id} onAsset={openAsset}
              onCloseFocus={() => navigate('projects')} reload={reload} toast={toast} />}
            {route.view === 'activity' && <ActivityScreen onRunDetail={setRunId} onAsset={openAsset} />}
            {route.view === 'updates' && <SourcesScreen data={data} reload={reload} onImport={openImport} toast={toast} />}
            {route.view === 'harness' && <SoftwareScreen reload={reload} toast={toast} onAsset={openAsset} />}
            {route.view === 'settings' && <SettingsScreen data={data} reload={reload} toast={toast}
              onSettings={settings} />}
          </>}
      </main>
    </div>
    {recordDialog&&<CollectionRecordDialog key={[recordDialog.mode,recordDialog.shelf?.id,recordDialog.bookId,recordDialog.item?.id].join(':')}
      action={recordDialog} data={data} onChange={setRecordDialog} onClose={()=>setRecordDialog(null)} onAsset={openAsset} reload={reload}
      toast={toast} navigate={navigate} onFlowCreate={createFrom}/>}
    {assetId && <AssetDrawer key={assetId + ':' + assetMode} id={assetId} initial={currentAsset} initialMode={assetMode} data={data} onClose={() => setAssetId('')}
      onRefresh={reload} onImport={options=>openImport({...options,unscoped:true})} onChooseFlow={setChoosing} onImportFlow={createFrom} toast={toast}
      onRelatedAsset={openAsset} onRelatedProject={(id) => { setAssetId(''); navigate('projects', id); }} onRelatedFlow={(id) => { setAssetId(''); navigate('flow', id); }} />}
    {runId && <RunDrawer key={runId} id={runId} onClose={() => setRunId('')} />}
    {importing && <ImportDialog key={importing.uid} options={importing} onTaxonomyChange={reload} offline={data.settings.offline}
      onClose={() => setImporting(null)} onSuccess={importSuccess} onHarness={() => { setImporting(null); navigate('harness'); }} />}
    {choosing && <Overlay title="加入工作流" subtitle={choosing.name} onClose={() => setChoosing(null)}
      footer={<Button icon="plus" variant="primary" onClick={() => addToFlow(choosing)}>新建工作流</Button>}>
      {data.flows.length ? <div className="list-panel pick-flow">
        {data.flows.map((flow) => <button className="source-list-row" type="button" key={flow.id} onClick={() => addToFlow(choosing, flow.id)}>
          <TypeIcon type="workflow" size={36} /><span><strong>{flow.name}</strong><small>{flow.nodeCount} 个节点</small></span>
          <Icon name="chevron" size={16} /></button>)}
      </div> : <Blank icon="workflow" title="暂无工作流" />}
    </Overlay>}
    {message && <div className={'toast toast-' + message.type} role={message.type === 'error' ? 'alert' : 'status'}>
      <Icon name={message.type === 'error' ? 'error' : 'success'} size={19} /><span>{message.value}</span>
    </div>}
  </div></TaxonomyContext.Provider>;
}

createRoot(document.querySelector('#root')).render(<OperationProgressProvider><App /></OperationProgressProvider>);
