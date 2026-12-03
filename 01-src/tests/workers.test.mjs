import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../server/app.mjs';
import { OWNER } from '../server/seed.mjs';
import { Store } from '../server/store.mjs';
import { WorkflowWorkers } from '../server/workers.mjs';

const execute = promisify(execFile);

async function fixture(t) {
  const suite = resolve('../02-产物/23-构建与归档', 'test-runs');
  await mkdir(suite, { recursive: true });
  const data = await mkdtemp(join(suite, 'worker-'));
  const app = await createApp({ data, publicRoot: resolve('../02-产物/23-构建与归档/build', 'public'), seed: false, background: false });
  t.after(() => app.close());
  const origin = await app.listen();
  await writeFile(join(data, '.runtime.json'), JSON.stringify({ url: origin, key: app.key }));
  for (const id of ['app_codex', 'app_hermes']) app.harnesses.save({ id, name: id }, OWNER);
  app.store.put('run', 'run_test', { id: 'run_test', actorId: OWNER.id, status: 'running' });
  const dispatch = (hostId, nodeId, extra = {}, signal) => app.workers.dispatch({
    hostId, prompt: '接收上游结果', timeoutSeconds: 8, ...extra,
  }, OWNER, { runId: 'run_test', nodeId, signal });
  const actorFor = (id) => {
    const { key } = app.harnesses.issueKey(id);
    return { key, actor: app.harnesses.actor(id, key) };
  };
  return { ...app, data, dispatch, actorFor };
}

test('Harness queue assigns only the authorized client and a lease completes at most once', async (t) => {
  const app = await fixture(t);
  const codex = app.actorFor('app_codex').actor;
  const hermes = app.actorFor('app_hermes').actor;
  await assert.rejects(app.workers.dispatch({ hostId: codex.id }, hermes, {
    runId: 'run_test', nodeId: 'node_denied',
  }), { code: 'host_denied' });

  const pending = app.dispatch(codex.id, 'node_claim', { input: { text: '上游输入' } });
  assert.throws(() => app.workers.claim(OWNER), { code: 'worker_required' });
  assert.equal(app.workers.claim(hermes).job, null);
  const { job } = app.workers.claim(codex);
  assert.deepEqual(job.input, { text: '上游输入' });
  assert.equal(app.workers.claim(codex).job, null);
  const completion = { leaseToken: job.leaseToken, ok: true, result: 'first' };
  assert.throws(() => app.workers.complete(hermes, job.id, completion), { code: 'worker_job_not_found' });
  assert.throws(() => app.workers.status(codex, job.id, { leaseToken: 'fake' }), { code: 'worker_lease_denied' });
  assert.deepEqual(app.workers.status(codex, job.id, completion), { status: 'claimed', active: true });
  assert.deepEqual(app.workers.complete(codex, job.id, completion), { status: 'succeeded' });
  assert.deepEqual(app.workers.complete(codex, job.id, { ...completion, result: 'second' }), { status: 'succeeded' });
  assert.equal(await pending, 'first');
});

async function createCommand(data) {
  const script = join(data, 'worker-fixture.mjs');
  await writeFile(script, [
    "import { writeFile } from 'node:fs/promises';",
    "import { basename } from 'node:path';",
    "import { setTimeout as delay } from 'node:timers/promises';",
    "const buffers = [];",
    "for await (const bytes of process.stdin) buffers.push(bytes);",
    "const { id, nodeId, prompt, input } = JSON.parse(Buffer.concat(buffers));",
    "if (input?.slow) {",
    "  await writeFile('started.txt', id);",
    "  await delay(15000);",
    "  await writeFile('completed.txt', id);",
    "}",
    "console.log(JSON.stringify({ nodeId, prompt, input, workspace: basename(process.cwd()), keyVisible: 'AGENTTB_CLIENT_KEY' in process.env }));",
  ].join('\n'));
  return script;
}

function launch(app, id, command, cwd) {
  const { key } = app.actorFor(id);
  return execute(process.execPath, [
    resolve('../02-产物/23-构建与归档/build/cli.mjs'), 'worker', '--data', app.data, '--client', id,
    '--adapter', 'custom', '--command', command, '--cwd', cwd, '--once',
  ], { windowsHide: true, env: { ...process.env, AGENTTB_CLIENT_KEY: key }, timeout: 10_000 });
}

test('two scoped CLI processes claim different jobs over the actual HTTP API', async (t) => {
  const app = await fixture(t);
  const command = await createCommand(app.data);
  const codex = join(app.data, 'codex-sandbox');
  const hermes = join(app.data, 'hermes-sandbox');
  await Promise.all([mkdir(codex), mkdir(hermes)]);
  const payload = { data: "影像素材 $(literal) & 'quoted'" };
  const [draft, review, cliCodex, cliHermes] = await Promise.all([
    app.dispatch('app_codex', 'draft', { input: payload }),
    app.dispatch('app_hermes', 'review', { input: [1, 2] }),
    launch(app, 'app_codex', command, codex),
    launch(app, 'app_hermes', command, hermes),
  ]);
  assert.deepEqual(draft, { nodeId: 'draft', prompt: '接收上游结果', input: payload, workspace: 'codex-sandbox', keyVisible: false });
  assert.deepEqual(review, { nodeId: 'review', prompt: '接收上游结果', input: [1, 2], workspace: 'hermes-sandbox', keyVisible: false });
  assert.equal(JSON.parse(cliCodex.stdout).status, 'succeeded');
  assert.equal(JSON.parse(cliHermes.stdout).status, 'succeeded');
});

test('cancelling a claimed job propagates to the live CLI process', async (t) => {
  const app = await fixture(t);
  const command = await createCommand(app.data);
  const controller = new AbortController();
  const pending = assert.rejects(app.dispatch('app_codex', 'pause', { input: { slow: true } }, controller.signal), { code: 'worker_cancelled' });
  const finished = launch(app, 'app_codex', command, app.data);
  const started = join(app.data, 'started.txt');
  try {
    const until = Date.now() + 3000;
    while (!await access(started).then(() => true, () => false)) {
      assert.ok(Date.now() < until, 'fixture worker did not start');
      await delay(40);
    }
  } finally {
    controller.abort();
  }
  const [, worker] = await Promise.all([pending, finished]);
  assert.equal(JSON.parse(worker.stdout).status, 'cancelled');
  await assert.rejects(access(join(app.data, 'completed.txt')), { code: 'ENOENT' });
});

test('a claimed job stays assigned after a restart and rejects a result beyond its deadline', async (t) => {
  const app = await fixture(t);
  const codex = app.actorFor('app_codex').actor;
  const pending = assert.rejects(app.dispatch(codex.id, 'node_expired', { timeoutSeconds: 1 }), { code: 'worker_timeout' });
  const { job } = app.workers.claim(codex);
  const restartedStore = new Store(app.data);
  t.after(() => restartedStore.close());
  const restartedWorkers = new WorkflowWorkers(restartedStore);
  assert.equal(restartedWorkers.claim(codex).job, null);
  assert.equal(restartedWorkers.status(codex, job.id, job).active, true);
  await pending;
  assert.deepEqual(restartedWorkers.complete(codex, job.id, {
    leaseToken: job.leaseToken, ok: true, result: 'late',
  }), { status: 'expired' });
});
