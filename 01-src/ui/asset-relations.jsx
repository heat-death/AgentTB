import React, { useEffect, useState } from 'react';
import { typeLabel } from '../shared/catalog.mjs';
import { api, encoded } from './api.js';
import { Button, Icon } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';

const packageStates = { snapshot: '库内快照', link: '本地引用', removed: '文件已回收', reference: '暂无本地文件' };
const dependencyLabels = { optional:'可选组件', dependency: '执行依赖', engine: '运行引擎', connection: '连接配置' };
const profileLabels = { soul: '人格', rule: '规则', prompt: '提示词', tool: '工具', memory: '记忆' };
const bindingLabels = { recorded: '同步记录', shared: '共享启用', paused: '共享暂停',
  conflict: '共享冲突', pending: '共享待完成', error: '共享失败' };

function Item({ name, details, onOpen }) {
  return <li className="relation-item">
    {onOpen ? <button className="text-button" type="button" onClick={onOpen}>
      {name}<Icon name="chevron" size={13} />
    </button> : <strong>{name}</strong>}
    {details && <small>{details}</small>}
  </li>;
}

function ToolItem({ tool, current, onOpen }) {
  const details = [
    tool.type && typeLabel(tool.type), tool.id === current && '当前工具', tool.archived && '已回收', tool.name && tool.missing && '入口文件缺失',
    ...(tool.kinds ?? []).map((kind) => dependencyLabels[kind]),
  ].filter(Boolean).join(' · ');
  return <Item name={tool.name || '未找到条目（' + tool.id + '）'} details={details}
    onOpen={tool.id !== current && !tool.archived && tool.name && onOpen ? () => onOpen(tool.id) : null} />;
}

export function AssetRelationsPanel({ asset, active, onOpenAsset, onOpenFlow, onOpenFiles, onOpenProject }) {
  const [open, setOpen] = useState(false);
  const [relations, setRelations] = useState(null);
  const [problem, setProblem] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || !active) return;
    const controller = new AbortController();
    setProblem(null);
    setRelations(null);
    api('/assets/' + encoded(asset.id) + '/relations', 'GET', undefined, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setRelations(data); })
      .catch((error) => { if (!controller.signal.aborted) setProblem(error); });
    return () => controller.abort();
  }, [open, active, asset.id, asset.revision, asset.source.version, asset.available, attempt]);

  const pkg = relations?.package;
  return <details className="asset-detail-section asset-relations" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>工具关联</summary>
    {open && <div className="asset-relation-groups">
      {problem && <RequestFailure error={problem} title="无法读取工具关联" onRetry={() => setAttempt((value) => value + 1)} />}
      {!problem && !relations && <div className="loading-inline" role="status"><Icon name="loading" className="spin" />正在读取关联</div>}
      {pkg && <section aria-label="交付包">
        <div className="pane-title">
          <h4>交付包</h4>
          {asset.available && <Button icon="files" onClick={onOpenFiles}>查看工具文件</Button>}
        </div>
        <p className="relation-package">{pkg.name}<small>{packageStates[pkg.state]}{pkg.version && ' · ' + pkg.version}</small></p>
        <ul aria-label="交付包成员">{pkg.members.map((tool) =>
          <ToolItem key={tool.id} tool={tool} current={asset.id} onOpen={onOpenAsset} />)}</ul>
      </section>}
      {!!relations?.projects?.length && <section><h4>关联的精选项目</h4><ul>
        {relations.projects.map((p) => <Item key={p.id} name={p.name} onOpen={() => onOpenProject(p.id)} />)}
      </ul></section>}
      {!!relations?.dependencies.length && <section>
        <h4>依赖</h4>
        <ul>{relations.dependencies.map((tool) =>
          <ToolItem key={tool.id} tool={tool} current={asset.id} onOpen={onOpenAsset} />)}</ul>
      </section>}
      {relations && !!(relations.dependents.length + relations.workflows.length + relations.profiles.length) && <section>
        <h4>被谁引用</h4>
        <ul>
          {relations.dependents.map((tool) => <ToolItem key={tool.id} tool={tool} current={asset.id} onOpen={onOpenAsset} />)}
          {relations.workflows.map((flow) =>
            <Item key={flow.id} name={flow.name} onOpen={onOpenFlow ? () => onOpenFlow(flow.id) : null}
              details={[flow.kind === 'workflow' ? 'Agent Workflow' : 'Tools Use Flow', !flow.enabled && '已停用',
                flow.nodes.map((node) => node.title || node.id).join('、')].filter(Boolean).join(' · ')} />)}
          {relations.profiles.map((profile) => <Item key={profile.id} name={profile.name}
            details={['角色配置', ...profile.roles.map((role) => profileLabels[role])].join(' · ')} />)}
        </ul>
      </section>}
      {!!relations?.bindings.length && <section>
        <h4>宿主绑定</h4>
        <ul>{relations.bindings.map((item) =>
          <Item key={item.kind + item.id} name={item.name} details={bindingLabels[item.status]} />)}</ul>
      </section>}
    </div>}
  </details>;
}