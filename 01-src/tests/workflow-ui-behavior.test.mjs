import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { OWNER } from '../server/seed.mjs';

async function library() {
  const root = resolve('../02-产物/23-构建与归档', 'workflow-editing', 'verify');
  await mkdir(root, { recursive: true });
  return mkdtemp(join(root, 'library-'));
}

function node(id, type, config) {
  return { id, title: id, type, config, position: { x: 0, y: 0 } };
}

function edge(source, target) {
  return { id: source + '_' + target, source, target };
}

async function request(app, origin, path, method = 'GET', body) {
  const reply = await fetch(origin + '/api' + path, {
    method, headers: { Authorization: 'Bearer ' + app.key, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: reply.status, body: await reply.json() };
}

test('two individually scheduled trigger nodes run only their connected steps, and graph changes pause the affected timer', async (t) => {
  const app = await createApp({ data: await library(), publicRoot: resolve('../02-产物/23-构建与归档/build/public'), seed: false, background: false });
  const origin = await app.listen();
  t.after(() => app.close());
  const graph = app.flows.save({
    name: '分别定时', kind: 'workflow',
    nodes: [
      node('daily', 'automation', { mode: 'trigger' }),
      node('interval', 'automation', { mode: 'trigger' }),
      node('dailyOut', 'output', { value: '{{previous.text}}' }),
      node('intervalOut', 'output', { value: '{{previous.text}}' }),
    ],
    edges: [edge('daily', 'dailyOut'), edge('interval', 'intervalOut')],
  }, OWNER);
  const path = '/flows/' + graph.id + '/schedule/';
  const change = { enabled: true, cadence: 'interval', intervalMinutes: 9, inputs: { text: '间隔任务' } };
  const reply = await request(app, origin, path + 'interval', 'PATCH', change);
  assert.equal(reply.status, 200);
  assert.equal(reply.body.nodeId, 'interval');
  assert.equal((await request(app, origin, path + 'dailyOut', 'PATCH', change)).status, 422);
  const due = Date.parse(reply.body.nextAt);
  const then = new Date(due);
  then.setHours(8, 15, 0, 0);
  const daily = app.schedules.save(graph.id, {
    enabled: true, cadence: 'daily', dailyAt: '08:15', inputs: { text: '每日任务' },
  }, OWNER, then.getTime() - 5_000, 'daily');
  assert.equal(Date.parse(daily.nextAt), then.getTime());
  app.schedules.tick(Math.max(due, then.getTime()));
  const [first, second] = await Promise.all(['daily', 'interval'].map((id) => {
    const status = app.schedules.get(graph.id, OWNER, id);
    assert.ok(status.lastRunId);
    return app.flows.wait(status.lastRunId, OWNER);
  }));
  assert.deepEqual(first.outputs, { dailyOut: '每日任务' });
  assert.deepEqual(second.outputs, { intervalOut: '间隔任务' });
  assert.deepEqual([first.triggerNodeId, second.triggerNodeId], ['daily', 'interval']);
  app.flows.save({
    ...graph, nodes: graph.nodes.filter(({ id }) => id !== 'intervalOut'),
    edges: graph.edges.filter(({ target }) => target !== 'intervalOut'),
  }, OWNER);
  app.schedules.tick(Date.parse(app.schedules.get(graph.id, OWNER, 'interval').nextAt));
  const paused = app.schedules.get(graph.id, OWNER, 'interval');
  assert.equal(paused.enabled, false);
  assert.equal(paused.lastRunId, second.id);
  assert.match(paused.lastError, /分支已修改/);
  assert.equal(app.schedules.get(graph.id, OWNER, 'daily').enabled, true);
  const permissions = '/flows/' + graph.id + '/permissions';
  const archived = await request(app, origin, permissions, 'PATCH', { revision: graph.revision + 1, archived: true });
  assert.equal(archived.status, 200);
  const restored = await request(app, origin, permissions, 'PATCH', { revision: archived.body.revision, archived: false });
  assert.equal(restored.status, 200);
  assert.equal(app.schedules.get(graph.id, OWNER, 'daily').enabled, false);
});

test('one-click managed Harness starts a local executable, resumes after restart and leaves older client credentials usable', async (t) => {
  const data = await library();
  const entry = join(data, 'fixture.mjs');
  await writeFile(entry, [
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const task = JSON.parse(input);",
    "process.stdout.write(JSON.stringify({text: task.prompt + ':' + task.input}));",
  ].join('\n'));
  const options = { data, publicRoot: resolve('../02-产物/23-构建与归档/build/public'), seed: false, background: false };
  let app = await createApp(options);
  let origin = await app.listen();
  t.after(() => app?.close());
  const original = app.harnesses.save({ name: '已有 Codex', kind: 'codex' }, OWNER);
  const key = app.harnesses.issueKey(original.id).key;
  const bad = await request(app, origin, '/workers/enroll', 'POST', { managed: true, adapter: 'custom' });
  assert.equal(bad.status, 422);
  assert.equal(app.harnesses.list().length, 1);
  const setup = await request(app, origin, '/workers/enroll', 'POST', {
    managed: true, adapter: 'custom', cwd: data, command: entry,
  });
  assert.equal(setup.status, 200, JSON.stringify(setup.body));
  assert.equal(setup.body.connection.ready, true);
  assert.equal(setup.body.key, undefined);
  const id = setup.body.profile.id;
  const flow = app.flows.save({
    name: '本机接入', kind: 'workflow', nodes: [
      node('worker', 'harness', { hostId: id, prompt: '核对', input: '{{input.text}}', timeoutSeconds: 8 }),
      node('output', 'output', { value: '{{previous.text}}' }),
    ], edges: [edge('worker', 'output')],
  }, OWNER);
  const execute = async (text) => app.flows.wait(app.flows.start(flow.id, { text }, OWNER).id, OWNER);
  const first = await execute('第一次');
  assert.equal(first.outputs.output, '核对:第一次', JSON.stringify(first));
  await app.close();
  app = null;
  app = await createApp(options);
  origin = await app.listen();
  const path = '/workers/' + id + '/connection';
  assert.equal((await request(app, origin, path)).body.ready, true);
  const second = await execute('重启后');
  assert.equal(second.outputs.output, '核对:重启后', JSON.stringify(second));
  assert.equal(app.harnesses.actor(original.id, key).name, '已有 Codex');
  assert.equal((await request(app, origin, path, 'PATCH', { enabled: false })).body.ready, false);
  assert.match((await execute('暂停后')).error, /已暂停/);
  assert.equal((await request(app, origin, path, 'PATCH', { enabled: true })).body.ready, true);
});
