import React, { useEffect, useState } from 'react';
import { typeLabel } from '../shared/catalog.mjs';
import { api, encoded } from './api.js';
import { Blank, Button, Icon, Notice, Overlay, TypeIcon } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';
import './archive.css';

const recordPath = (item, flow) => (flow ? '/flows/' : '/assets/') + encoded(item.id);
const archivePath = (item, flow) => recordPath(item, flow) + (flow ? '/permissions' : '');
const kindLabel = (item, flow) => flow
  ? item.kind === 'workflow' ? 'Agent Workflow' : 'Tools Use Flow'
  : typeLabel(item.type);

export function DeleteItemDialog({ flow = false, ...props }) {
  return flow ? <FlowRemoval {...props} flow /> : <ToolRemoval {...props} />;
}

function ToolRemoval({ item, onClose, onDeleted }) {
  const path = recordPath(item, false) + '/removal';
  const [plan, setPlan] = useState(null);
  const [selection, setSelection] = useState({ association: true, files: false });
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    api(path, 'GET', undefined, { signal: controller.signal }).then(setPlan)
      .catch((problem) => { if (!controller.signal.aborted) setError(problem); });
    return () => controller.abort();
  }, [path, version]);

  const association = selection.association && plan?.association.allowed;
  const files = selection.files && plan?.files.allowed;
  const mode = files && association ? 'both' : files ? 'files' : association ? 'association' : '';

  function toggle(key, checked) {
    setSelection((previous) => ({ ...previous, [key]: checked }));
  }

  async function remove() {
    setError(null);
    setBusy(true);
    try {
      const updated = await api(path, 'POST', { revision: plan.revision, mode });
      await onDeleted({ mode, item: updated });
    } catch (problem) {
      setError(problem);
      if (problem.code === 'revision_conflict' || problem.code === 'removal_changed') {
        setPlan(null);
        setVersion((value) => value + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  return <Overlay title="删除工具" subtitle={item.name} icon={<Icon name="trash" />} onClose={onClose} busy={busy}
    footer={<><Button onClick={onClose} disabled={busy}>取消</Button>
      <Button icon="trash" className="danger-text" disabled={!mode} onClick={remove} busy={busy}>移到回收区</Button></>}>
    <div className="form-stack">
      {error && <RequestFailure error={error} onRetry={!plan && !busy ? () => {
        setError(null);
        setVersion((value) => value + 1);
      } : undefined} />}
      {!plan && !error && <div className="loading-inline" role="status">正在核对文件和关联…</div>}
      {plan && <>
        <fieldset className="tool-removal-options">
          <legend>删除范围</legend>
          {[
            ['association', ' AgentTB 关联', '从库里隐藏此条目，仍可在回收区恢复关联。'],
            ['files', '本地文件', '把 AgentTB 管理的文件和版本快照移到回收区。'],
          ].map(([key, label, description]) => <label className="tool-removal-option" key={key}>
            <input type="checkbox" checked={Boolean(selection[key] && plan[key].allowed)} aria-label={'删除' + label}
              disabled={!plan[key].allowed || busy} onChange={(event) => toggle(key, event.target.checked)} />
            <span><strong>删除{label}</strong><small>{plan[key].allowed ? description : plan[key].reason}</small></span>
          </label>)}
        </fieldset>
        {mode && <div className="tool-removal-impact" aria-label="受影响的项目">
          {(plan.workflows.length > 0 || plan.dependents.length > 0 || plan.profiles?.length > 0) && <p>下列引用将显示为不可用，恢复后可继续使用。</p>}
          {!!plan.workflows.length && <p><strong>工作流</strong>{plan.workflows.map(({ name }) => name).join('、')}</p>}
          {!!plan.dependents.length && <p><strong>依赖此工具的条目</strong>{plan.dependents.map(({ name }) => name).join('、')}</p>}
          {!!plan.projects?.length && <p><strong>精选项目</strong>{plan.projects.map(({ name }) => name).join('、')}</p>}
          {!!plan.profiles?.length && <p><strong>角色配置</strong>{plan.profiles.map(({ name }) => name).join('、')}</p>}
          {!!plan.managedTargets.length && <p><strong>受管理的宿主同步</strong>{plan.managedTargets.join('、')}</p>}
          {plan.shares?.filter(row => row.status === 'shared').map(row => <p key={row.id}><strong>{row.name} 共享</strong>共享入口随此操作暂停。</p>)}
          {!!plan.sharedWith.length && <p><strong>同一文件来源</strong>{plan.sharedWith.map(({ name }) => name).join('、')}</p>}
        </div>}
      </>}
    </div>
  </Overlay>;
}

function FlowRemoval({ item, flow, provided = [], dirty = false, onClose, onDeleted }) {
  const [revision, setRevision] = useState(item.revision);
  const [name, setName] = useState(item.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api(archivePath(item, flow), 'PATCH', { revision, archived: true });
      await onDeleted();
    } catch (problem) {
      setError(problem.message);
      if (problem.code === 'revision_conflict') {
        const current = await api(recordPath(item, flow)).catch(() => null);
        if (current?.archived) await onDeleted();
        else if (current) {
          setRevision(current.revision);
          setName(current.name);
          setError('条目已有新版本。请核对名称后再次确认删除。');
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return <Overlay title={flow ? '删除工作流' : '删除工具'} subtitle={name} icon={<Icon name="trash" />} onClose={onClose} busy={busy}
    footer={<><Button onClick={onClose} disabled={busy}>取消</Button>
      <Button icon="trash" className="danger-text" onClick={remove} busy={busy}>移到回收区</Button></>}>
    <div className="form-stack">
      <p>可在回收区恢复。{flow ? '流程的历史版本和运行记录会保留。' : '工具的本地文件和历史版本会保留。'}</p>
      {flow ? <p className="muted-small">调用此流程的节点在恢复之前无法运行。</p> :
        <p className="muted-small">引用此工具的节点可改用其他工具。</p>}
      {provided.length > 0 && <p>以下条目使用该流程作为提供方，移除后将重新检查可用入口。{provided.map((p) => p.name).join('、')}</p>}
      {dirty && <Notice>本页未保存的流程修改会保留在本机草稿。</Notice>}
      {error && <Notice variant="error">{error}</Notice>}
    </div>
  </Overlay>;
}

export function ArchiveDrawer({ reload, toast, onClose }) {
  const [entries, setEntries] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function read(signal) {
    try {
      const [assets, files, flows, profiles, books] = await Promise.all([
        api('/assets?archived=true', 'GET', undefined, { signal }),
        api('/assets?filesRemoved=true', 'GET', undefined, { signal }),
        api('/flows?archived=true', 'GET', undefined, { signal }),
        api('/profiles?archived=true','GET',undefined,{signal}),api('/books?archived=true','GET',undefined,{signal}),
      ]);
      const tools = [...new Map([...assets, ...files].map((item) => [item.id, item])).values()];
      setEntries([...tools.map((item) => ({ item, flow: false })), ...flows.map((item) => ({ item, flow: true })), ...profiles.map(item=>({item,resource:'profiles'})), ...books.map(item=>({item,resource:'books'}))]);
    } catch (problem) {
      if (!signal?.aborted) setError(problem.message);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, []);

  async function restore(item, flow, files = false, resource) {
    const path = resource ? '/'+resource+'/'+encoded(item.id) : files ? recordPath(item, false) + '/restore-files' : archivePath(item, flow);
    setBusy(path);
    setError('');
    try {
      await api(path, files ? 'POST' : 'PATCH', files ? { revision: item.revision } : { revision: item.revision, archived: false });
      await read();
      await reload();
      toast((files ? '已恢复本地文件 ' : '已恢复 ') + item.name);
    } catch (problem) {
      setError(problem);
      if (problem.code === 'revision_conflict') await read();
    } finally {
      setBusy('');
    }
  }

  return <Overlay drawer title="回收区" onClose={onClose} busy={Boolean(busy)}>
    <div className="form-stack">
      {error && <RequestFailure error={error} />}
      {!entries && !error && <p role="status">正在读取回收区…</p>}
      {!entries && error && <Button icon="refresh" onClick={() => { setError(''); void read(); }}>重新读取</Button>}
      {entries?.length === 0 && <Blank icon="archive" title="回收区为空" />}
      {entries?.map(({ item, flow, resource }) => <div className="archive-row" key={(resource||'')+archivePath(item, flow)}>
        <TypeIcon size={35} type={flow ? 'workflow' : item.type} />
        <div><strong>{item.name}</strong><small>{resource==='profiles'?'角色配置':resource==='books'?(item.kind==='memory'?'记忆库':'知识库'):kindLabel(item, flow)}{item.localRemoval?.recoverable && ' · 本地文件在回收区'}</small></div>
        <div className="archive-row-actions">
          {(flow || item.archived) && <Button aria-label={(item.localRemoval?.recoverable ? '恢复关联 ' : '恢复 ') + item.name}
            onClick={() => restore(item, flow, false, resource)} busy={busy === archivePath(item, flow)} disabled={Boolean(busy)}>
            {flow || resource ? '恢复' : '恢复关联'}
          </Button>}
          {!flow && item.localRemoval?.recoverable && <Button aria-label={'恢复本地文件 ' + item.name}
            onClick={() => restore(item, false, true)} busy={busy === recordPath(item, false) + '/restore-files'} disabled={Boolean(busy)}>
            恢复本地文件
          </Button>}
        </div>
      </div>)}
    </div>
  </Overlay>;
}
