import { cleanError, insist, record, safeId } from './errors.mjs';
import { OWNER } from './seed.mjs';

const scheduler = { ...OWNER, name: '工作流定时触发' };
const timestamp = (time) => new Date(time).toISOString();
const scheduleKey = (flow, node) => node ? flow + ':' + safeId(node, '定时节点') : flow;
const isTrigger = (node) => node.type === 'automation' && node.config.mode === 'trigger';

function nextTime(time, cadence, interval, dailyAt) {
  if (cadence !== 'daily') return timestamp(time + interval * 60_000);
  const [hour, minute] = dailyAt.split(':').map(Number);
  const next = new Date(time);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= time) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, minute, 0, 0);
  }
  return next.toISOString();
}

function reachable(flow, start) {
  if (!start) return flow.nodes;
  const targets = new Set([start]);
  for (const id of targets) {
    for (const edge of flow.edges) if (edge.source === id) targets.add(edge.target);
  }
  return flow.nodes.filter(({ id }) => targets.has(id));
}

function branchShape(flow, nodeId) {
  const nodes = reachable(flow, nodeId);
  const ids = new Set(nodes.map((node) => node.id));
  return JSON.stringify({
    nodes: nodes.map(({ id, type, config }) => ({ id, type, config })),
    edges: flow.edges.filter(({ source, target }) => ids.has(source) && ids.has(target))
      .map(({ source, target, sourceHandle }) => ({ source, target, sourceHandle })),
  });
}

function checkChildVersions(store, flow, start = '', seen = new Set()) {
  const key = flow.id + ':' + flow.revision;
  if (seen.has(key)) return;
  seen.add(key);
  for (const node of reachable(flow, start).filter(({ type }) => type === 'flow')) {
    const version = Number(node.config.version);
    const saved = Number.isSafeInteger(version) && version > 0 &&
      store.get('flowRevision', node.config.flowId + ':' + version);
    insist(saved && saved.kind !== 'workflow', '请先锁定 Tools Use Flow「' + node.title + '」的版本', 422, 'schedule_child_version');
    checkChildVersions(store, saved, '', seen);
  }
}

export class WorkflowSchedules {
  constructor(store, flows) {
    this.store = store;
    this.flows = flows;
  }

  get(id, actor, nodeId = '') {
    insist(actor.role === 'owner', '仅工作台可以访问定时触发配置', 403, 'forbidden');
    const flow = this.flows.get(id, actor);
    insist(flow.kind === 'workflow', '定时触发仅用于 Agent Workflow', 422, 'workflow_schedule_kind');
    return this.store.get('workflowSchedule', scheduleKey(id, nodeId)) ?? {
      flowId: id, nodeId, enabled: false, revision: null, cadence: 'interval', intervalMinutes: 60, dailyAt: '09:00',
      inputs: {}, nextAt: '', lastRunId: '', lastAttemptAt: '', lastError: '',
    };
  }

  save(id, change, actor, time = Date.now(), nodeId = '') {
    const schedule = this.get(id, actor, nodeId);
    const { enabled, cadence = 'interval', intervalMinutes = 60, dailyAt = '09:00', inputs } = change ?? {};
    insist(typeof enabled === 'boolean', '请设置是否启用定时触发');
    insist(cadence === 'interval' || cadence === 'daily', '请选择定时方式');
    insist(Number.isInteger(intervalMinutes) && intervalMinutes >= 1 && intervalMinutes <= 10_080,
      '运行间隔需为 1 至 10080 分钟');
    insist(typeof dailyAt === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(dailyAt), '请选择有效的每日运行时间');
    insist(record(inputs), '定时输入需要命名字段');
    const flow = this.flows.get(id, actor);
    insist(!enabled || (flow.enabled && !flow.archived), '请先启用工作流', 422, 'workflow_schedule_disabled');
    if (enabled && nodeId) {
      insist(flow.nodes.some((node) => node.id === nodeId && isTrigger(node)),
        '请先保存定时节点', 422, 'schedule_node_missing');
      insist(flow.edges.some((edge) => edge.source === nodeId), '请为定时节点连接下一步', 422, 'schedule_node_unconnected');
    }
    if (enabled) checkChildVersions(this.store, flow, nodeId);
    return this.store.put('workflowSchedule', scheduleKey(id, nodeId), {
      ...schedule, nodeId, enabled, cadence, intervalMinutes, dailyAt, inputs, lastError: '',
      revision: enabled ? flow.revision : schedule.revision,
      nextAt: enabled ? nextTime(time, cadence, intervalMinutes, dailyAt) : '',
    });
  }

  pauseArchived(flowId) {
    for (const schedule of this.store.list('workflowSchedule').filter((item) => item.flowId === flowId && item.enabled)) {
      this.store.put('workflowSchedule', scheduleKey(flowId, schedule.nodeId), {
        ...schedule, enabled: false, nextAt: '', lastError: '工作流已移到回收区，定时已暂停',
      });
    }
  }

  tick(time = Date.now()) {
    const due = this.store.list('workflowSchedule').filter((schedule) =>
      schedule.enabled && Date.parse(schedule.nextAt) <= time);
    if (!due.length) return;
    const active = this.store.list('run').filter(({ status }) => status === 'queued' || status === 'running');
    for (const schedule of due) {
      const { flowId, nodeId, cadence, intervalMinutes, dailyAt, inputs } = schedule;
      const key = scheduleKey(flowId, nodeId);
      schedule.nextAt = nextTime(time, cadence, intervalMinutes, dailyAt);
      schedule.lastAttemptAt = timestamp(time);
      schedule.lastError = '';
      this.store.put('workflowSchedule', key, schedule);
      const flow = this.store.get('flow', flowId);
      if (flow?.kind !== 'workflow' || !flow.enabled || flow.archived) {
        schedule.lastError = '工作流已停用、归档或移除';
      } else if (nodeId && !flow.nodes.some((node) => node.id === nodeId && isTrigger(node))) {
        schedule.enabled = false;
        schedule.nextAt = '';
        schedule.lastError = '定时节点已移除，定时已暂停';
      } else if (!schedule.revision) {
        schedule.lastError = '请重新确认并保存定时执行的流程版本';
      } else if (nodeId && flow.revision !== schedule.revision &&
          branchShape(flow, nodeId) !== branchShape(this.store.require('flowRevision', flowId + ':' + schedule.revision), nodeId)) {
        schedule.enabled = false;
        schedule.nextAt = '';
        schedule.lastError = '定时分支已修改，请重新启用并保存定时';
      } else if (active.some((run) => run.flowId === flowId &&
        (!nodeId || !run.triggerNodeId || run.triggerNodeId === nodeId))) {
        schedule.lastError = '上次运行仍在进行，已跳过本次';
      } else {
        try {
          schedule.lastRunId = this.flows.start(flowId, inputs, scheduler, {
            version: schedule.revision, ...(nodeId && { triggerNodeId: nodeId }),
          }).id;
          active.push({ flowId, triggerNodeId: nodeId });
        } catch (error) {
          schedule.lastError = cleanError(error).message;
        }
      }
      this.store.put('workflowSchedule', key, schedule);
    }
  }
}
