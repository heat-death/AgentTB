import { isAbsolute, join } from 'node:path';
import { AppError, insist, safeId } from './errors.mjs';
import { newId } from './store.mjs';
import { pollWorker, resolveWorker } from './worker.mjs';

const family = 'workerConnection';
const adapters = { codex: 'Codex', claude: 'Claude Code', hermes: 'Hermes', deepseek: 'DeepSeek Harness', custom: '自定义 Harness' };

export class WorkerConnections {
  constructor(store, harnesses, workers) {
    this.store = store;
    this.harnesses = harnesses;
    this.workers = workers;
    this.active = new Map();
    this.errors = new Map();
    this.closing = false;
  }

  async prepare(connection) {
    try {
      return await resolveWorker({ ...connection, client: 'local' });
    } catch (problem) {
      throw new AppError(problem.message, 422, problem.code || 'worker_setup');
    }
  }

  status(id) {
    const connection = this.store.get(family, safeId(id));
    return connection ? { ...connection, ready: this.active.has(id), error: this.errors.get(id) || '' } : null;
  }

  async enroll(value, actor) {
    const { adapter, command = '' } = value;
    const cwd = value.cwd || join(this.store.root, 'outputs');
    insist(typeof adapter === 'string' && Object.hasOwn(adapters, adapter), '请选择 Harness');
    insist(typeof command === 'string' && (!command || isAbsolute(command)), '请输入入口文件绝对路径');
    insist(typeof cwd === 'string', '请输入项目目录');
    const prepared = await this.prepare({ adapter, command, cwd });
    insist(!this.closing, 'AgentTB 正在关闭', 409);
    const profile = this.harnesses.save({
      id: newId('worker'), name: adapters[adapter] + ' · 本机', kind: adapter,
    }, actor);
    const connection = this.store.put(family, profile.id, { id: profile.id, adapter, command, cwd, enabled: true });
    this.start(connection, prepared);
    return { profile, connection: this.status(profile.id) };
  }

  start(connection, prepared) {
    const { id } = connection;
    insist(!this.closing, 'AgentTB 正在关闭', 409);
    if (this.active.has(id)) return;
    const profile = this.store.get('harness', id);
    insist(profile?.enabled, '请先启用此 Harness', 422, 'host_unavailable');
    const actor = { role: 'agent', id, name: profile.name };
    const controller = new AbortController();
    this.errors.delete(id);
    const queue = {
      claim: () => this.workers.claim(actor),
      status: (jobId, body) => this.workers.status(actor, jobId, body),
      complete: (jobId, body) => this.workers.complete(actor, jobId, body),
    };
    const task = pollWorker(queue, prepared, controller.signal).catch((problem) => {
      if (!controller.signal.aborted) this.errors.set(id, problem.message);
    }).finally(() => this.active.delete(id));
    this.active.set(id, { controller, task });
  }

  async setEnabled(id, enabled) {
    const connection = this.store.require(family, safeId(id), '找不到此 Harness 的本机连接');
    insist(typeof enabled === 'boolean', '请设置是否接入 Harness');
    if (enabled) {
      this.start(connection, await this.prepare(connection));
    } else {
      const active = this.active.get(id);
      active?.controller.abort();
      await active?.task;
      this.errors.delete(id);
    }
    this.store.put(family, id, { ...connection, enabled });
    return this.status(id);
  }

  async restore() {
    for (const connection of this.store.list(family).filter(({ enabled }) => enabled)) {
      try {
        this.start(connection, await this.prepare(connection));
      } catch (problem) {
        this.errors.set(connection.id, problem.message);
      }
    }
  }

  async close() {
    this.closing = true;
    const active = [...this.active.values()];
    for (const { controller } of active) controller.abort();
    await Promise.all(active.map(({ task }) => task));
  }
}
