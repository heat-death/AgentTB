import React, { useEffect, useState } from 'react';
import { api, encoded } from './api.js';
import { Button, Field, Notice } from './components.jsx';
import { typeLabel } from '../shared/catalog.mjs';
import { InstallationPanel } from './install-location.jsx';

const names = { required: '必需', optional: '可选', engine: '运行引擎' };
function locationLabel(component) {
  if(component.missing) return '引用缺失';
  if(component.archived) return '已回收';
  if(component.locationCount) return '已登记安装位置';
  if(component.sourceOnly) return '仅资料卡';
  return component.available ? '库中有文件' : '尚未下载';
}
function Branch({ parent, assets, openAsset, path, onEdit, onReload, initial = false }) {
  const [open, toggle] = useState(initial),
    [rows, setRows] = useState(null),
    [problem, setProblem] = useState(''),
    [pick, setPick] = useState(''),
    [kind, setKind] = useState('optional');
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false),
    [address, setAddress] = useState(''),
    [importType, setImportType] = useState('engine'),
    [busy, setBusy] = useState(false),
    [install, setInstall] = useState('');
  const base = '/assets/' + encoded(parent.id);
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    api(base + '/relations', 'GET', undefined, { signal: ctl.signal })
      .then((r) => {
        if (!ctl.signal.aborted) setRows(r.components);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setProblem(e.message);
      });
    return () => ctl.abort();
  }, [base, open, parent.revision, assets]);
  async function change(id, mode) {
    const dependencies = (parent.dependencies || []).filter((x) => x !== id),
      optionalComponents = (parent.optionalComponents || []).filter((x) => x !== id);
    if (mode === 'required') dependencies.push(id);
    if (mode === 'optional') optionalComponents.push(id);
    await onEdit({ dependencies, optionalComponents });
  }
  async function action(fn) {
    setBusy(true);
    setProblem('');
    try {
      await fn();
    } catch (e) {
      setProblem(e.message);
    } finally {
      setBusy(false);
    }
  }
  const children = rows?.children || [];
  const choices = assets.filter(
    (a) => !path.includes(a.id) && a.id !== parent.id && !children.some((c) => c.id === a.id) && !a.archived
  );
  const matching = (d) =>
    assets.find(
      (a) =>
        !a.archived &&
        a.id !== parent.id &&
        [a.name, a.installPolicy?.packageName, a.type === 'engine' ? a.runner?.engine : ''].some(
          (value) => typeof value === 'string' && value.toLowerCase() === d.name.toLowerCase()
        )
    );
  const visibleChoices = choices.filter(
    (a) =>
      !filter.trim() ||
      [a.name, a.description, a.installPolicy?.packageName]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase())
  );
  return (
    <details
      className={onEdit ? 'asset-detail-section component-panel' : 'component-subtree'}
      open={open}
      onToggle={(e) => {
        if (e.target === e.currentTarget) toggle(e.currentTarget.open);
      }}
    >
      <summary>
        {onEdit ? '组件与引擎' : '下级组件'}
        {children.length > 0 ? ' · ' + children.length : ''}
      </summary>
      {open && (
        <div className="form-stack">
          {rows && !children.length && <small className="muted-small">尚未关联组件</small>}
          {children.length > 0 && (
            <ul className="component-tree">
              {children.map((c) => (
                <li key={c.id}>
                  <div className="component-line">
                    <div>
                      <strong>{c.name || c.id}</strong>
                      <small>
                        {[
                          names[c.kind],
                          c.type && typeLabel(c.type),
                          locationLabel(c),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </div>
                    {assets.some((a) => a.id === c.id) && (
                      <button className="text-button" onClick={() => openAsset(c.id)}>
                        详情
                      </button>
                    )}
                  </div>
                  {onEdit && (
                    <div className="wrap-actions">
                      {!c.archived && !c.missing && (
                        <button className="text-button" onClick={() => setInstall(install === c.id ? '' : c.id)}>
                          安装位置
                        </button>
                      )}
                      {c.kind !== 'engine' && (
                        <>
                          <select
                            aria-label={'更改组件关系 ' + (c.name || c.id)}
                            value={c.kind}
                            disabled={busy}
                            onChange={(e) => action(() => change(c.id, e.target.value))}
                          >
                            <option value="required">必需</option>
                            <option value="optional">可选</option>
                          </select>
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => action(() => change(c.id, ''))}
                          >
                            解除组件关系
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {install === c.id && assets.find((a) => a.id === c.id) && (
                    <InstallationPanel
                      asset={assets.find((a) => a.id === c.id)}
                      initialOpen
                      onRefresh={onReload}
                    />
                  )}
                  {c.children > 0 && !path.includes(c.id) && assets.find((a) => a.id === c.id) && (
                    <Branch
                      parent={assets.find((a) => a.id === c.id)}
                      assets={assets}
                      openAsset={openAsset}
                      path={[...path, c.id]}
                      onReload={onReload}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          {onEdit && rows?.declarations && (
            <div className="component-declarations">
              <strong>来源声明</strong>
              <small>
                {rows.declarations.source.startsWith('https://') ? (
                  <a href={rows.declarations.source} target="_blank" rel="noreferrer">
                    查看上游清单 ↗
                  </a>
                ) : (
                  rows.declarations.source
                )}{' '}
                · {rows.declarations.version?.slice(0, 12)}
              </small>
              {rows.declarations.items.length ? (
                <ul>
                  {rows.declarations.items.map((d) => {
                    const hit = matching(d),
                      linked = hit && children.some((c) => c.id === hit.id);
                    return (
                      <li key={d.kind + d.name}>
                        {d.name} <code>{d.range}</code> · {names[d.kind]}{' '}
                        {linked ? (
                          <small>已关联</small>
                        ) : (
                          <button
                            type="button"
                            className="text-button"
                            disabled={busy}
                            onClick={() => {
                              setKind(d.kind);
                              setAdding(true);
                              setFilter(hit ? '' : d.name);
                              setPick(hit?.id || '');
                            }}
                          >
                            {hit ? '选择 ' + hit.name : '匹配库中条目'}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <small>此清单没有声明运行时或可选包</small>
              )}
            </div>
          )}
          {onEdit && (
            <>
              <div className="wrap-actions">
                <Button icon="plus" onClick={() => setAdding(!adding)}>
                  关联组件
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      const declarations = await api(base + '/component-declarations', 'POST', {});
                      setRows((r) => ({ ...r, declarations }));
                    })
                  }
                >
                  读取来源声明
                </Button>
              </div>
              {adding && (
                <div className="form-stack">
                  {rows?.candidates.length > 0 && (
                    <small>同仓候选 · {rows.candidates.map((c) => c.name).join('、')}</small>
                  )}
                  <Field label="搜索待关联的组件">
                    <input
                      value={filter}
                      placeholder="输入名称或用途"
                      onChange={(e) => {
                        setFilter(e.target.value);
                        setPick('');
                      }}
                    />
                  </Field>
                  <Field label="选择库中条目">
                    <select value={pick} onChange={(e) => setPick(e.target.value)}>
                      <option value="">选择组件或引擎</option>
                      {visibleChoices.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} · {typeLabel(a.type)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="使用关系">
                    <select value={kind} onChange={(e) => setKind(e.target.value)}>
                      <option value="optional">可选</option>
                      <option value="required">必需</option>
                    </select>
                  </Field>
                  <Button
                    disabled={busy || !pick}
                    onClick={() =>
                      action(async () => {
                        await change(pick, kind);
                        setPick('');
                        setAdding(false);
                      })
                    }
                  >
                    保存组件关系
                  </Button>
                  <details>
                    <summary>从 GitHub 收录组件</summary>
                    <div className="form-stack">
                      <Field label="GitHub 地址">
                        <input
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder="https://github.com/…"
                        />
                      </Field>
                      <Field label="条目类型">
                        <select value={importType} onChange={(e) => setImportType(e.target.value)}>
                          {['engine', 'library', 'script', 'skill', 'mcp', 'model', 'plugin'].map((t) => (
                            <option key={t} value={t}>
                              {typeLabel(t)}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Button
                        disabled={!address.trim() || busy}
                        onClick={() =>
                          action(async () => {
                            const out = await api('/import/github', 'POST', {
                              url: address.trim(),
                              type: importType,
                              mode: 'reference',
                            });
                            await onReload();
                            if (out.assets?.length !== 1) {
                              setProblem('该来源包含多个条目，请从上方清单选择具体组件。');
                              return;
                            }
                            await change(out.assets[0].id, kind);
                            setAddress('');
                            setAdding(false);
                          })
                        }
                      >
                        收录地址并关联
                      </Button>
                    </div>
                  </details>
                </div>
              )}
            </>
          )}
          {problem && <Notice variant="error">{problem}</Notice>}
        </div>
      )}
    </details>
  );
}
export function ToolComponents(props) {
  return (
    <Branch
      {...props}
      path={[props.parent.id]}
      initial={
        props.parent.type === 'engine' ||
        !!props.parent.dependencies?.length ||
        !!props.parent.optionalComponents?.length
      }
    />
  );
}
