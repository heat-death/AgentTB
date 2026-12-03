import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError, insist, label, record, safeId } from './errors.mjs';
import { newId, now } from './store.mjs';

const FAMILY = 'workerJob';
const active = (job) => job.status === 'queued' || job.status === 'claimed';
const hashLease = (lease) => createHash('sha256').update(lease).digest();

function boundedJson(value, maxBytes, field) {
  const encoded = JSON.stringify(value);
  insist(encoded !== undefined && Buffer.byteLength(encoded) <= maxBytes, field + '不是有效的 JSON 或数据过大', 422, 'worker_data');
  return JSON.parse(encoded);
}

export class WorkflowWorkers {
  constructor(store) {
    this.store = store;
    this.queued = store.db.prepare(
      "SELECT value FROM documents WHERE family = 'workerJob' AND json_extract(value, '$.hostId') = ? " +
      "AND json_extract(value, '$.status') = 'queued' ORDER BY json_extract(value, '$.createdAt'), id",
    );
  }

  worker(actor) {
    insist(actor.role === 'agent' && this.store.get('harness', actor.id)?.enabled,
      '请使用启用的 Harness 接入令牌', 403, 'worker_required');
  }

  save(job, status, fields = {}) {
    return this.store.put(FAMILY, job.id, { ...job, ...fields, status });
  }

  refresh(job, signal) {
    if (!active(job)) return job;
    const run = this.store.get('run', job.runId);
    if (signal?.aborted || !['queued', 'running'].includes(run?.status)) {
      return this.save(job, 'cancelled', { finishedAt: now() });
    }
    if (Date.now() >= Date.parse(job.deadlineAt)) return this.save(job, 'expired', { finishedAt: now() });
    if (!this.store.get('harness', job.hostId)?.enabled) return this.save(job, 'disabled', { finishedAt: now() });
    return job;
  }

  async dispatch(config, actor, { runId, nodeId, signal }) {
    const hostId = safeId(config.hostId, 'Harness 标识');
    insist(actor.role === 'owner' || actor.role === 'agent' && actor.id === hostId,
      '当前客户端只可向自己的 Harness 交派任务', 403, 'host_denied');
    insist(this.store.get('harness', hostId)?.enabled, '找不到已启用的 Harness', 422, 'host_unavailable');
    const prompt = label(config.prompt, 'Harness 任务', 16_000);
    const input = boundedJson(config.input ?? null, 64 * 1024, 'Harness 输入');
    const timeout = config.timeoutSeconds ?? 300;
    insist(Number.isInteger(timeout) && timeout >= 1 && timeout <= 1800,
      'Harness 超时应为 1 到 1800 秒的整数', 422, 'worker_timeout_value');
    if (signal?.aborted) throw new AppError('已取消 Harness 任务', 409, 'worker_cancelled');

    const id = newId('job');
    this.store.put(FAMILY, id, {
      id, hostId, runId: safeId(runId), nodeId: safeId(nodeId), prompt, input, status: 'queued', createdAt: now(),
      deadlineAt: new Date(Date.now() + timeout * 1000).toISOString(),
    });

    for (;;) {
      const job = this.store.tx(() => this.refresh(this.store.require(FAMILY, id), signal));
      if (job.status === 'succeeded') return job.result;
      if (job.status === 'failed') throw new AppError(job.error, 422, 'worker_failed');
      if (job.status === 'expired') throw new AppError('Harness 在时限内没有完成任务，请检查工作进程及其本地登录状态', 504, 'worker_timeout');
      if (job.status === 'cancelled') throw new AppError('已取消 Harness 任务', 409, 'worker_cancelled');
      if (job.status === 'disabled') throw new AppError('目标 Harness 已停用', 403, 'host_disabled');
      await delay(200, undefined, { signal }).catch((error) => {
        if (!signal?.aborted) throw error;
      });
    }
  }

  claim(actor) {
    this.worker(actor);
    // Only one connection can assign a queued job. A lost claim expires instead of rerunning.
    return this.store.tx(() => {
      for (const row of this.queued.all(actor.id)) {
        const job = this.refresh(JSON.parse(row.value));
        if (job.status !== 'queued') continue;
        const leaseToken = randomBytes(32).toString('base64url');
        this.save(job, 'claimed', { leaseHash: hashLease(leaseToken).toString('hex'), claimedAt: now() });
        const { id, runId, nodeId, prompt, input, deadlineAt } = job;
        return { job: { id, runId, nodeId, prompt, input, deadlineAt, leaseToken } };
      }
      return { job: null };
    });
  }

  claimed(actor, id, body) {
    const job = this.store.get(FAMILY, safeId(id, '任务标识'));
    insist(job?.hostId === actor.id, '找不到分配给该 Harness 的任务', 404, 'worker_job_not_found');
    insist(job.leaseHash && typeof body?.leaseToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.leaseToken) &&
      timingSafeEqual(Buffer.from(job.leaseHash, 'hex'), hashLease(body.leaseToken)),
    '任务凭据无效', 403, 'worker_lease_denied');
    return this.refresh(job);
  }

  status(actor, id, body) {
    this.worker(actor);
    return this.store.tx(() => {
      const job = this.claimed(actor, id, body);
      return { status: job.status, active: job.status === 'claimed' };
    });
  }

  complete(actor, id, body) {
    this.worker(actor);
    insist(record(body) && typeof body.ok === 'boolean', '请提交任务结果状态');
    return this.store.tx(() => {
      const job = this.claimed(actor, id, body);
      if (job.status !== 'claimed') return { status: job.status };
      if (body.ok) {
        const result = boundedJson(body.result, 256 * 1024, 'Harness 输出');
        this.save(job, 'succeeded', { result, finishedAt: now() });
        return { status: 'succeeded' };
      }
      const error = label(body.error, 'Harness 失败信息', 500);
      this.save(job, 'failed', { error, finishedAt: now() });
      return { status: 'failed' };
    });
  }
}
