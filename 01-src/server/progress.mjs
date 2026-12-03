import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { AppError, insist } from './errors.mjs';

const context = new AsyncLocalStorage();
const TTL = 120_000;
const LIMIT = 160;

export function reportProgress(patch) {
  const job = context.getStore();
  if (!job || job.status !== 'running') return;
  if (Object.hasOwn(patch, 'stage')) {
    job.stage = patch.stage;
    job.done = null;
    job.total = null;
    job.unit = '';
  }
  for (const key of ['subject', 'done', 'total', 'unit', 'overall']) {
    if (Object.hasOwn(patch, key)) job[key] = patch[key];
  }
}

export class Operations {
  constructor() {
    this.jobs = new Map();
  }

  prune() {
    const time = Date.now();
    for (const [id, entry] of this.jobs) {
      if (entry.finishedAt && time - entry.finishedAt > TTL) this.jobs.delete(id);
    }
  }

  list(actor) {
    this.prune();
    return [...this.jobs.values()].filter((entry) => actor.role === 'owner' || (entry.actor === actor.id && entry.role === actor.role))
      .map(({ actor: _actor, role: _role, ...entry }) => entry);
  }

  async run({ id = randomUUID(), actor, label }, action) {
    insist(typeof id === 'string' && /^[a-z0-9-]{18,64}$/i.test(id), '进度标识无效');
    this.prune();
    if (this.jobs.has(id)) throw new AppError('请求已经登记，请刷新进度后再试', 409, 'operation_conflict');
    if (this.jobs.size >= LIMIT) {
      const finished = [...this.jobs].find(([, item]) => item.finishedAt);
      if (finished) this.jobs.delete(finished[0]);
      else return action();
    }
    const job = {
      id, actor: actor.id, role: actor.role, label, stage: '正在准备', subject: '',
      startedAt: Date.now(), finishedAt: null, status: 'running', done: null, total: null, unit: '', overall: null,
    };
    this.jobs.set(id, job);
    try {
      const value = await context.run(job, action);
      job.status = 'done';
      return value;
    } catch (error) {
      job.status = 'failed';
      throw error;
    } finally {
      job.finishedAt = Date.now();
    }
  }
}
