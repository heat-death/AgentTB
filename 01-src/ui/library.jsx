import React, { useEffect, useRef, useState } from 'react';
import { PURPOSES, TYPES, VERSION, assetShelves, catalogItems, itemShelves, collectionFor, purposeLabel, typeLabel } from '../shared/catalog.mjs';
import { Brand, Blank, Button, Icon, IconButton, TypeArt, overlayKeys } from './components.jsx';
import { coverFile, previewURL, sourceName } from './api.js';
import { COMPATIBILITY_LABELS, compatibilityFor } from '../shared/compatibility.mjs';
import { useTaxonomy } from './taxonomy.jsx';
import { StructuredCard } from './collection-records.jsx';
import { ArchiveDrawer, DeleteItemDialog } from './archive.jsx';
import { usageLabels } from './usage.jsx';
import './library-browser.css';
import './curation.css';

function navIcon(type) {
  return TYPES[type]?.icon ?? 'file';
}

export function Sidebar({ route, navigate, data, open, close, count }) {
  const {groups: COLLECTIONS} = useTaxonomy();
  const selectedType = route.view === 'library' ? route.type : '';
  const selectedGroup = collectionFor(selectedType)?.id;
  const rail = useRef(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    rail.current?.querySelector('.brand-wrap button')?.focus();
    const desktop = matchMedia('(min-width: 801px)');
    const onResize = () => { if (desktop.matches) closeRef.current?.(); };
    desktop.addEventListener('change', onResize);
    return () => { desktop.removeEventListener('change', onResize); previous?.focus?.(); };
  }, [open]);
  const inventory=catalogItems(data);
  const counts=new Map(COLLECTIONS.map((group)=>[group.id,inventory.filter((item)=>itemShelves(item).some((key)=>group.shelves.some((s)=>s.id===key))).length]));
  const jump = (view, key) => { navigate(view, key); close?.(); };

  function sidebarLink(label, icon, selected, click, badge) {
    return <button type="button" aria-current={selected ? 'page' : undefined} onClick={click}
      className={'sidebar-link' + (selected ? ' sidebar-active' : '')}>
      <Icon name={icon} size={18} /><span>{label}</span>{badge > 0 && <small>{badge}</small>}
    </button>;
  }
  return <>
    {open && <div className="mobile-shade" onClick={close} />}
    <aside ref={rail} className={'sidebar' + (open ? ' sidebar-open' : '')} aria-label="工作台导航"
      onKeyDown={open ? (event) => overlayKeys(event, rail.current, close) : undefined}>
      <div className="brand-wrap"><Brand /><IconButton className="mobile-only" icon="close" label="收起导航" onClick={close} /></div>
      <nav className="sidebar-scroll">
        <div className="nav-section">
          <div className="nav-label">工作台</div>
          {sidebarLink('全部工具', 'library', route.view === 'library' && !selectedType, () => jump('library'), inventory.length)}
          {sidebarLink('Agents Workflow', 'workflow', ['flows', 'flow'].includes(route.view), () => jump('flows'))}
          {sidebarLink('精选开源项目', 'star', route.view === 'projects', () => jump('projects'))}
        </div>
        <div className="nav-section nav-types">
          <div className="nav-label">管理大类</div>
          {COLLECTIONS.map((group) => <React.Fragment key={group.id}>
            {sidebarLink(group.label, group.icon, selectedGroup === group.id || group.id === 'config' && route.view === 'profiles', () => jump('library', group.id),
              counts.get(group.id))}
          </React.Fragment>)}
        </div>
      </nav>
      <nav className="nav-section nav-system sidebar-management" aria-label="管理">
        <div className="nav-label">管理</div>
        {sidebarLink('调用记录', 'history', route.view === 'activity', () => jump('activity'))}
        {sidebarLink('来源与更新', 'refresh', route.view === 'updates', () => jump('updates'))}
        {sidebarLink('软件接入', 'plug', route.view === 'harness', () => jump('harness'))}
        {sidebarLink('设置与迁移', 'settings', route.view === 'settings', () => jump('settings'))}
      </nav>
      <div className="sidebar-foot">
        <span className="disk-indicator"><Icon name="disk" size={18} /></span>
        <span><strong>本地工具库</strong><small>AgentTB v{data.version ?? VERSION}</small></span>
      </div>
    </aside>
  </>;
}

export function Topbar({ query, onQuery, searchRef, onEnter, openImport, openMenu, offline, onOffline, onUpdates, diagnostics, projectMode }) {
  const networkMode = offline ? '离线模式' : '本地运行';
  return <header className="topbar">
    <div className="topbar-left">
      <IconButton icon="menu" className="mobile-only" label="打开导航" onClick={openMenu} />
      <form className="search" role="search" onSubmit={(event) => { event.preventDefault(); onEnter(); }}>
        <Icon name="search" size={18} />
        <input ref={searchRef} aria-label={projectMode ? '搜索精选项目' : '搜索工具或 GitHub 地址'} value={query}
          placeholder={projectMode ? '搜索项目、网址、标签或备注' : '搜索工具，或粘贴 GitHub 地址'} onChange={(event) => onQuery(event.target.value)} />
        {query ? <IconButton icon="close" label="清空搜索" onClick={() => onQuery('')} /> : <kbd>Ctrl K</kbd>}
      </form>
    </div>
    <div className="topbar-actions">
      <button type="button" className={'network-chip' + (offline ? ' network-offline' : '')} aria-label={networkMode}
        title={offline ? '恢复联网访问' : '切换离线模式'} onClick={onOffline}>
        {offline ? <Icon name="offline" size={16} /> : <><Icon className="network-mobile-icon" name="disk" size={16} /><span className="online-dot" /></>}
        <span className="network-name">{networkMode}</span>
      </button>
      {diagnostics}
      <IconButton className="topbar-update" icon="refresh" label="来源与更新" onClick={onUpdates} />
      {!projectMode && <Button variant="primary" icon="plus" className="topbar-import" onClick={openImport}>导入工具</Button>}
    </div>
  </header>;
}

function ResourceVisual({ asset }) {
  const path = coverFile(asset);
  const url = path ? previewURL(asset, path) + '&view=card' : '';
  const [failed, setFailed] = useState('');
  const showCover = Boolean(url && failed !== url);
  const tone = TYPES[asset.type]?.tone || 'teal';
  return <span className={'resource-visual tone-' + tone + (showCover ? ' has-cover' : '')} aria-hidden="true">
    {showCover ? <img className="resource-cover" alt="" src={url} loading="lazy" decoding="async" onError={() => setFailed(url)} /> :
      <span className="resource-object"><TypeArt type={asset.type} size={100} /></span>}
  </span>;
}

function assetInstallStatus(asset) {
  if (asset.source?.filesRemoved) return { tone: 'warning', icon: 'archive', label: '文件已回收' };
  if (asset.missing) return { tone: 'warning', icon: 'error', label: '本地文件缺失' };
  if (asset.locationCount) return {tone:'ready',icon:'link',label:'已登记 '+asset.locationCount+' 个安装位置'};
  if (asset.sourceRecord) return {tone:'neutral',icon:'files',label:'已收录资料卡'};
  if (asset.type==='library' && asset.available && asset.source?.acquisition?.kind==='github') return {tone:'ready',icon:'files',label:'已收录源码'};
  if (asset.source?.kind === 'web') return { tone: 'pending', icon: 'link', label: '网址引用' };
  if (asset.source?.acquisition?.status === 'reference') return { tone: 'pending', icon: 'download', label: '未下载' };
  if (!asset.available) return { tone: 'neutral', icon: 'disk', label: '文件未就绪' };
  if (asset.source?.acquisition?.kind === 'github') return { tone: 'ready', icon: 'check', label: '已下载' };
  if (asset.source?.mode === 'link') return { tone: 'ready', icon: 'link', label: '已链接本地' };
  return { tone: 'ready', icon: 'check', label: '已保存到本地' };
}

function githubLink(value) {
  try {
    const link = new URL(value);
    const [owner, repository] = link.pathname.split('/').slice(1);
    if (link.origin !== 'https://github.com' || link.username || link.password || !owner || !repository) return null;
    return { url: link.href, name: owner + '/' + repository };
  } catch {
    return null;
  }
}

function CardUpstream({ link, name }) {
  return link && <a className="card-upstream" href={link.url} target="_blank" rel="noreferrer"
    aria-label={'打开上游 ' + name} title={link.url}><span>{link.name}</span><Icon name="external" size={12} /></a>;
}

export function AssetCard({ asset, open, onFavorite, onDelete, list = false }) {
  const {groups,byId:shelfById} = useTaxonomy();
  const acquisition = asset.source?.acquisition;
  const source = acquisition?.kind === 'github' ? 'GitHub' : sourceName(asset.source);
  const upstream = githubLink(asset.source?.url || acquisition?.url) || (asset.source?.kind === 'web' && { url: asset.source.url, name: new URL(asset.source.url).hostname });
  const status = assetInstallStatus(asset);
  const shelf=assetShelves(asset)[0];
  const location = asset.externalLocation || asset.available && (asset.browsePath || ['工具目录',collectionFor(shelf,groups)?.label,shelfById[shelf]?.label,asset.name].filter(Boolean).join(' / '));
  return <article data-asset-id={asset.id} className={'asset-card asset-tool-card' + (list ? ' asset-row' : '') +
    (!asset.enabled ? ' asset-disabled' : '')}>
    <div className="asset-main">
      <ResourceVisual asset={asset} />
      <div className="asset-copy">
        <small className="asset-kind">{asset.customShelfLabel || typeLabel(asset.type)}{asset.usage?.mode === 'dependent' && ' · 随父项使用'}</small>
        <button type="button" className="asset-card-title" aria-label={'查看 ' + asset.name} onClick={() => open(asset.id)}>
          {asset.name}
        </button>
        {asset.description && <span className="asset-description">{asset.description}</span>}
      </div>
      <div className="asset-meta">
        <div className="asset-installed">
          <span className={'asset-status asset-status-' + status.tone}><Icon name={status.icon} size={14} />{status.label}</span>
          {!asset.enabled && <span className="asset-paused">已停用</span>}
          {location && <span className="asset-location" title={location}>{location}</span>}
        </div>
        <div className="asset-source">
          <span className="card-source" title={'来源 ' + source}><Icon name={acquisition?.kind === 'github' ? 'github' : 'disk'} size={13} />{source}</span>
          <CardUpstream link={upstream} name={asset.name} />
        </div>
      </div>
    </div>
    {(onDelete || onFavorite) && <div className="asset-tool-actions" role="group" aria-label={asset.name + ' · 工具操作'}>
      {onDelete && <IconButton icon="trash" className="asset-action-delete" label={'删除工具 ' + asset.name} onClick={() => onDelete(asset)} />}
      {onFavorite && <IconButton icon="star" className={'asset-action-favorite' + (asset.favorite ? ' starred' : '')}
        label={(asset.favorite ? '取消收藏 ' : '收藏 ') + asset.name} onClick={() => onFavorite(asset)} aria-pressed={Boolean(asset.favorite)} />}
    </div>}
  </article>;
}

const SOURCES = {
  web: '项目网址', github: 'GitHub', github_reference: 'GitHub · 待下载', harness: '本机软件',
  local: '本地导入', custom: '自研', seed: '内置示例', unknown: '来源待确认',
};

const FAMILIES = {
  'remotion-dev/skills': 'Remotion',
  'larksuite/cli': '飞书 CLI',
  'greensock/gsap-skills': 'GSAP',
  'heygen-com/hyperframes': 'HyperFrames',
};

function repositoryFor(asset) {
  return asset.source?.url?.match(/^https:\/\/github\.com\/([^/]+)\/([^/?#]+)/i)?.slice(1).join('/').replace(/\.git$/i, '') || '';
}

function sourceKeys(asset) {
  const source = asset.source?.acquisition;
  if (source?.kind === 'harness' && source.hosts?.length) return source.hosts.map(({ name }) => 'host:' + name);
  if (source?.kind === 'github' && source.status === 'reference') return ['github_reference'];
  return [source?.kind ?? 'unknown'];
}

function rowFor(asset) {
  const repository = repositoryFor(asset);
  const purposes = asset.purposes?.length ? asset.purposes : ['uncategorized'];
  const compatibility = compatibilityFor(asset);
  const familyKey = repository.toLowerCase();
  const familyName = FAMILIES[familyKey] || repository.split('/').at(-1);
  return {
    asset, repository, familyKey, familyName, purposes,
    sources: asset.entity ? [asset.entity==='book' && ['copy','link'].includes(asset.source?.mode) ? 'local' : 'custom'] : sourceKeys(asset),
    compatibility: [compatibility.kind, ...compatibility.hosts.map((host) => 'host:' + host)],
  };
}

function selectedMatches(selected, choices) {
  return !selected.length || selected.some((key) => choices.includes(key));
}

function facetOptions(baseRows, availableRows, field, selected, label, preferred = []) {
  const known = new Set([...selected, ...baseRows.flatMap((row) => row[field])]);
  const counts = new Map();
  for (const row of availableRows) for (const key of new Set(row[field])) {
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...preferred.filter((key) => known.has(key)), ...[...known].filter((key) => !preferred.includes(key))
    .sort((a, b) => label(a).localeCompare(label(b), 'zh-CN'))].map((key) => ({
    key, label: label(key), count: counts.get(key) || 0,
  }));
}

function FacetBar({ label, options, total, selected, change, icon, className = '' }) {
  return <div className={'library-facet ' + className}>
    <span className="facet-label">{label}</span>
    <div className="library-filters" role="group" aria-label={'按' + label + '筛选'}>
      <button type="button" aria-pressed={!selected.length} onClick={() => change([])}>
        {'全部' + label}<span className="facet-count">{total}</span>
      </button>
      {options.map((item) => <button key={item.key} type="button" aria-pressed={selected.includes(item.key)}
        disabled={!item.count && !selected.includes(item.key)}
        onClick={() => change(selected.includes(item.key) ? selected.filter((key) => key !== item.key) : [...selected, item.key])}>
        {icon?.(item.key) && <Icon name={icon(item.key)} size={15} />}{item.label}<span className="facet-count">{item.count}</span>
      </button>)}
    </div>
  </div>;
}

function FacetSelect({ label, options, selected, change }) {
  const value = selected.length > 1 ? '_multiple' : selected[0] || '';
  return <label>{label} <select value={value} onChange={(event) => change(event.target.value ? [event.target.value] : [])}>
    <option value="">全部</option>
    {selected.length > 1 && <option value="_multiple" disabled>已选 {selected.length} 项</option>}
    {options.map((item) => <option key={item.key} value={item.key}
      disabled={!item.count && !selected.includes(item.key)}>{item.label} · {item.count}</option>)}
  </select></label>;
}

function shelfEntries(rows) {
  const families = new Map();
  for (const row of rows) {
    if (!row.familyKey) continue;
    if (!families.has(row.familyKey)) families.set(row.familyKey, []);
    families.get(row.familyKey).push(row);
  }
  const shown = new Set();
  return rows.flatMap((row) => {
    const members = families.get(row.familyKey);
    if (!members || members.length < 2) return [{ asset: row.asset }];
    if (shown.has(row.familyKey)) return [];
    shown.add(row.familyKey);
    return [{ family: row, count: members.length,
      ready: members.filter(({ asset }) => asset.available).length,
      pending: members.filter(({ asset }) => !asset.available && asset.source?.acquisition?.status === 'reference').length }];
  });
}

function FamilyCard({ family, count, ready, pending, open, grid }) {
  const upstream = githubLink('https://github.com/' + family.repository);
  return <article className={'asset-card asset-tool-card family-card' + (grid ? '' : ' asset-row')}>
    <div className="asset-main">
      <span className="resource-visual family-visual" aria-hidden="true">
        <span className="resource-object family-art"><Icon name="layers" size={32} /></span>
      </span>
      <div className="asset-copy">
        <small className="asset-kind">同源条目</small>
        <button type="button" className="asset-card-title" onClick={open} aria-label={'查看同源条目 ' + family.familyName}>
          {family.familyName}
        </button>
        <span className="asset-description">{count} 项工具</span>
      </div>
      <div className="asset-meta">
        <div className="asset-installed">
          {!!ready && <span className="asset-status asset-status-ready"><Icon name="check" size={14} />{ready} 项本地可用</span>}
          {!!pending && <span className="asset-status asset-status-pending"><Icon name="download" size={14} />{pending} 项未下载</span>}
        </div>
        <div className="asset-source"><CardUpstream link={upstream} name={family.familyName} /></div>
      </div>
    </div>
  </article>;
}

export function LibraryScreen({ data, type, childType='', onChild, query, onImport, onAsset, onFavorite, view, setView, reload, toast, onRecord, navigate }) {
  const {groups,byId:shelfById}=useTaxonomy();
  const group = collectionFor(type,groups);

  const [usageMode, setUsageMode] = useState('independent');
  const [includePins, setIncludePins] = useState(true);
  const [sources, setSources] = useState([]);
  const [purposes, setPurposes] = useState([]);
  const [compatibility, setCompatibility] = useState([]);
  const [collapsed, setCollapsed] = useState([]);
  const [starred, setStarred] = useState(false);
  const [family, setFamily] = useState(null);
  const [deleteItem, setDeleteItem] = useState(null);
  const [showArchive, setShowArchive] = useState(false);
  const familyScroll = useRef(0);
  useEffect(() => { setFamily(null); setCollapsed([]); }, [query,childType]);

  const term = query.trim().normalize('NFKC').toLowerCase();
  const category = group?.shelves.map((s)=>s.id) || [];
  const inCollection=catalogItems(data).filter((item)=>!group||itemShelves(item).some((key)=>category.includes(key)));
  const collectionRows = inCollection.map(rowFor).filter((row) => {
    if (starred && !row.asset.favorite) return false;
    if (!term) return true;
    const item = row.asset;
    const haystack = [item.name, item.description, ...itemShelves(item).map((s)=>shelfById[s]?.label),typeLabel(item.type), sourceName(item.source), item.source?.url, row.familyName,
      ...row.purposes, ...row.purposes.map(purposeLabel), ...(item.origins || []).map((origin) => origin.hostName)]
      .join(' ').normalize('NFKC').toLowerCase();
    return term.split(/\s+/).every((part) => haystack.includes(part));
  });
  const baseRows=collectionRows.filter(({asset})=>!childType||itemShelves(asset).includes(childType));
  const matchesPurpose = (row) => selectedMatches(purposes, row.purposes);
  const matchesSources = (row) => selectedMatches(sources, row.sources);
  const matchesCompatibility = (row) => selectedMatches(compatibility, row.compatibility);
  const modeOf = ({ asset }) => asset.usage?.mode || 'unknown';
  const inUsage = (row) => usageMode === 'all' || modeOf(row) === usageMode;
  const usageBase = baseRows.filter((row) => matchesPurpose(row) && matchesSources(row) && matchesCompatibility(row));
  const usageCounts = { independent: 0, dependent: 0, unknown: 0, all: usageBase.length };
  for (const row of usageBase) usageCounts[modeOf(row)]++;
  const pins = usageMode === 'independent' ? usageBase.filter((row) => modeOf(row) !== 'independent' && row.asset.usage?.pinned) : [];
  const scopedRows = baseRows.filter(inUsage);
  const fromPurpose = scopedRows.filter((row) => matchesSources(row) && matchesCompatibility(row));
  const fromSources = scopedRows.filter((row) => matchesPurpose(row) && matchesCompatibility(row));
  const fromCompatibility = scopedRows.filter((row) => matchesPurpose(row) && matchesSources(row));
  const compatibilityLabel = (key) => key.startsWith('host:') ? key.slice(5) : COMPATIBILITY_LABELS[key];
  const purposeOptions = facetOptions(baseRows, fromPurpose, 'purposes', purposes, purposeLabel, Object.keys(PURPOSES));
  const sourceLabel = (key) => key.startsWith('host:') ? key.slice(5) : SOURCES[key];
  const sourceOptions = facetOptions(baseRows, fromSources, 'sources', sources, sourceLabel, Object.keys(SOURCES));
  const compatibilityOptions = facetOptions(baseRows, fromCompatibility, 'compatibility', compatibility,
    compatibilityLabel, Object.keys(COMPATIBILITY_LABELS));
  const matching = fromPurpose.filter(matchesPurpose);
  const showing = family ? matching.filter((row) => row.familyKey === family.key &&
    (!family.shelf||itemShelves(row.asset).includes(family.shelf))&&(!family.purpose || row.purposes.includes(family.purpose))) : matching;
  const title = family?.name || (term ? '搜索结果' : group?.label || '工具库');
  const grid = view !== 'list';
  const bySubtype=Boolean(group&&!childType&&!family);
  const facetRows=collectionRows.filter(row=>inUsage(row)&&matchesPurpose(row)&&matchesSources(row)&&matchesCompatibility(row));
  const sections=bySubtype ? group.shelves.map(s=>[s.id,showing.filter(row=>itemShelves(row.asset).includes(s.id))]) :
    family||term ? [['',showing]] : purposeOptions.filter(p=>!purposes.length||purposes.includes(p.key))
      .map(p=>[p.key,showing.filter(row=>row.purposes.includes(p.key))]);

  function createTool(key = childType, purpose = purposes.length===1?purposes[0]:'', created) {
    const shelf=created || shelfById[key];
    if (shelf?.archived) return;
    if (!shelf && group?.shelves.some((s)=>s.entity)) {
      if(group.id==='docs')return createTool('memory-book',purpose);
      return onRecord({mode:'choose',collection:group,select:(kind,created)=>createTool(kind,purpose,created)});
    }
    if(shelf?.entity)return onRecord({mode:'add',shelf,purpose});
    onRecord(null);
    onImport({method:'manual',collection:group?.id,shelf:shelf?.id,type:shelf?.type||group?.types[0],subtype:shelf?.subtype,purpose});
  }
  function openRecord(item) {
    if(item.entity==='book'||item.entity==='entry')return onRecord({mode:'book',bookId:item.entity==='book'?item.id:item.bookId,entryId:item.entity==='entry'?item.id:''});
    if(item.entity==='flow')return navigate('flow',item.id);
    onRecord({mode:'edit',item,shelf:shelfById[item.shelf]});
  }
  function openFamily(row, key) {
    const main = document.getElementById('main-content');
    familyScroll.current = main?.scrollTop || 0;
    setFamily({ key:row.familyKey,name:row.familyName,...(bySubtype?{shelf:key}:{purpose:key}) });
    if (main) main.scrollTop = 0;
  }
  function closeFamily() {
    setFamily(null);
    requestAnimationFrame(() => {
      const main = document.getElementById('main-content');
      if (main) main.scrollTop = familyScroll.current;
    });
  }

  return <div className="workspace library-page" data-enter>
    {family && <Button className="family-back" icon="back" onClick={closeFamily}>返回工具库</Button>}
    <div className="page-heading library-heading">
      <div><h1>{title}</h1><p>{term ? '「' + query.trim() + '」 · ' : ''}{showing.length} 项资源
        {group && <> · {childType?shelfById[childType]?.label:group.shelves.length+' 个小类'}</>}</p></div>
      <div className="heading-actions">
        {!family && !shelfById[childType]?.archived && <Button icon="plus" variant="primary" onClick={() => createTool()}>{childType?'新建'+shelfById[childType]?.label:group?.id==='docs'?'新建记忆库':group?.id==='creative'?'新建创作资产':'新建工具'}</Button>}
        <Button icon="archive" onClick={() => setShowArchive(true)}>回收区</Button>
        <button type="button" className="collection-star" aria-pressed={starred} onClick={() => setStarred(!starred)} title="只看收藏">
          <Icon name="star" size={16} /><span>收藏</span>
        </button>
        <div className="view-toggle" aria-label="展示视图">
          <IconButton icon="grid" label="卡片视图" aria-pressed={grid} onClick={() => setView('grid')} />
          <IconButton icon="list" label="列表视图" aria-pressed={!grid} onClick={() => setView('list')} />
        </div>
      </div>
    </div>
    {!family && <div className="library-filter-panel">
      {group&&<div className="library-facet subtype-facet"><span className="facet-label">小类</span><div className="library-filters" role="group" aria-label="按小类筛选">
        <button aria-pressed={!childType} onClick={()=>onChild('')}>全部小类<span className="facet-count">{facetRows.length}</span></button>
        {group.shelves.filter((s)=>!s.archived || s.id===childType || inCollection.some((item)=>item.customShelfId===s.id)).map((s)=><button key={s.id} aria-pressed={s.id===childType} onClick={()=>onChild(s.id)}>
          {s.label}{s.archived?'（已停用）':''}<span className="facet-count">{facetRows.filter(({asset})=>itemShelves(asset).includes(s.id)).length}</span></button>)}
        <button type="button" className="shelf-management" onClick={()=>onRecord({mode:'shelves',collection:group})}><Icon name="sliders" size={14}/>管理小类</button></div></div>}
      <div className="library-facet usage-facet"><span className="facet-label">使用方式</span>
        <div className="library-filters" role="group" aria-label="按独立性筛选">
          {Object.entries({ ...usageLabels, all: '全部' }).map(([key,label]) =>
            <button key={key} type="button" aria-pressed={usageMode === key} onClick={() => {
              setUsageMode(key); setIncludePins(false); setCollapsed([]);
            }}>{key === 'independent' && childType === 'skill' ? '纯 Skill' : label}<span className="facet-count">{usageCounts[key]}</span></button>)}
        </div></div>
      <FacetBar label="用途" options={purposeOptions} total={fromPurpose.length} selected={purposes} change={setPurposes}
        icon={(key) => PURPOSES[key]?.icon} />
      <FacetBar label="来源" options={sourceOptions} total={fromSources.length} selected={sources} change={setSources} />
      <FacetBar label="兼容性" options={compatibilityOptions} total={fromCompatibility.length} selected={compatibility} change={setCompatibility} />
      <div className="library-lenses">
        <details className="library-filter-menus">
          <summary>列表筛选</summary>
          <div className="library-select-group">
            <FacetSelect label="用途" options={purposeOptions} selected={purposes} change={setPurposes} />
            <FacetSelect label="来源" options={sourceOptions} selected={sources} change={setSources} />
            <FacetSelect label="兼容性" options={compatibilityOptions} selected={compatibility} change={setCompatibility} />
          </div>
        </details>
      </div>
    </div>}
    {!family && pins.length > 0 && <details className="pinned-tools" open={includePins} onToggle={(e) => setIncludePins(e.currentTarget.open)}>
      <summary>固定显示 · {pins.length} 项</summary>
      <div className="asset-list">{pins.map(({ asset }) => <AssetCard key={asset.id} asset={asset} open={onAsset} onFavorite={onFavorite} list />)}</div>
    </details>}
    {!showing.length && !(bySubtype&&!term&&!starred&&!purposes.length&&!sources.length&&!compatibility.length&&['config','docs'].includes(group.id)) && <Blank icon={term ? 'search' : navIcon(type)}
      title={usageBase.length && !usageCounts[usageMode] ? '当前筛选没有工具' : term || sources.length || compatibility.length || purposes.length ? '没有找到匹配的工具' : starred ? '暂无收藏' : '这里还没有资源'}
      description={usageBase.length && !usageCounts[usageMode] ? '可切到全部，或查看有待核实的条目。' : term ? '可以换一个关键词，或粘贴 GitHub 地址导入。' : starred ? '点击工具卡上的星标即可收藏。' :
        family ? '' : '可新建工具，或从本地文件、GitHub 和已安装软件导入。'}
      action={usageBase.length && !usageCounts[usageMode] ? <Button onClick={() => setUsageMode('all')}>查看全部使用方式</Button> : starred ? <Button onClick={() => setStarred(false)}>显示全部资源</Button> : !family && !shelfById[childType]?.archived &&
        <Button icon="plus" onClick={() => createTool()}>新建条目</Button>} />}
    {sections.map(([key, rows]) => {
      if (!rows.length && !(bySubtype&&!term&&!starred&&!purposes.length&&!sources.length&&!compatibility.length&&['profile','memory-book','knowledge-book'].includes(key))) return null;
      const heading = bySubtype ? shelfById[key].label + (shelfById[key].archived ? '（已停用）' : '') : key ? purposeLabel(key) : family ? '同源条目' : '匹配的工具';
      const isExpanded = !collapsed.includes(key);
      const pane = 'library-shelf-' + encodeURIComponent(key || 'results');
      const entries = family || term ? rows.map(({ asset }) => ({ asset })) : shelfEntries(rows);
      return <section className="purpose-section" key={key} aria-label={heading}>
        <div className="section-heading"><h2>{heading}</h2><span className="shelf-count">{rows.length} 项</span>
          <div className="library-shelf-actions">
            {key && !shelfById[bySubtype?key:childType]?.archived && <button type="button" className="text-button" aria-label={'在' + heading + '新建工具'}
              onClick={() => createTool(bySubtype?key:childType,bySubtype?undefined:key)}><Icon name="plus" size={14} />新建</button>}
            <button type="button" className="text-button" aria-expanded={isExpanded} aria-controls={pane}
              onClick={() => setCollapsed(isExpanded ? [...collapsed, key] : collapsed.filter((item) => item !== key))}>
              {isExpanded ? '收起列表' : '展开列表'} <Icon name="down" size={14} className={isExpanded ? 'shelf-chevron-up' : ''} />
            </button>
          </div>
        </div>
        <div id={pane} className={(grid ? 'asset-grid' : 'asset-list') + ' library-shelf'} hidden={!isExpanded}>
          {isExpanded && !rows.length && <small className="muted-small">暂无{heading}</small>}
          {isExpanded && entries.map((entry) => entry.family ?
            <FamilyCard key={'family:' + entry.family.familyKey} family={entry.family} count={entry.count} ready={entry.ready} pending={entry.pending} grid={grid} open={() => openFamily(entry.family, key)} /> :
            entry.asset.entity ? <StructuredCard key={entry.asset.entity+entry.asset.id} item={entry.asset} onOpen={openRecord}
              onRemove={item=>onRecord({mode:'archive',item})} list={!grid}/> :
            <AssetCard key={entry.asset.id} asset={entry.asset} open={onAsset} onFavorite={onFavorite}
              onDelete={setDeleteItem} list={!grid} />)}
        </div>
      </section>;
    })}
    {deleteItem && <DeleteItemDialog item={deleteItem} onClose={() => setDeleteItem(null)} onDeleted={async ({ mode }) => {
      await reload();
      setDeleteItem(null);
      toast(mode === 'files' ? '本地文件已移到回收区' : mode === 'both' ? '文件和关联已移到回收区' : '工具关联已移到回收区');
    }} />}
    {showArchive && <ArchiveDrawer reload={reload} toast={toast} onClose={() => setShowArchive(false)} />}
  </div>;
}
