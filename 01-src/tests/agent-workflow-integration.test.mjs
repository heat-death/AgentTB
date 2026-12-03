import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { OWNER } from '../server/seed.mjs';

const base = resolve('../02-产物/23-构建与归档/agent-workflow/verify');
const publicRoot = resolve('../02-产物/23-构建与归档/build/public');
const queue = (id, type, config) => ({ id, type, config, title: id, position: { x: 0, y: 0 } });
const link = (source, target) => ({ id: source + '__' + target, source, target, sourceHandle: 'out', targetHandle: 'in' });
const result = (model, text) => ({ model, choices: [{ message: { content: text } }], usage: { total_tokens: 4 } });

test('Agent Workflow composes two model endpoints, two Harness workers, an automation, a direct tool and a Tools Use Flow', { timeout: 20_000 }, async (t) => {
  await mkdir(base, { recursive: true });
  const data = await mkdtemp(join(base, 'graph-'));
  const calls = [];
  let resume;
  const bothModels = new Promise((resolve) => { resume = resolve; });
  function modelRequest(url, body) {
    calls.push({ url, body });
    if (calls.length === 2) resume();
    return bothModels.then(() => result(body.model, 'answer-' + body.model));
  }
  const local = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    response.setHeader('Content-Type', 'application/json');
    const payload = JSON.parse(body);
    const value = request.url === '/normalize' ? String(payload.text).trim() : await modelRequest(request.url, payload);
    response.end(JSON.stringify(value));
  });
  await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve));
  const cloud = 'https://workflow-test.example.invalid/v1/chat/completions';
  const provider = (url, options) => String(url) === cloud
    ? modelRequest(cloud, JSON.parse(options.body)).then((data) => Response.json(data))
    : fetch(url, options);
  const app = await createApp({
    data, publicRoot, seed: false, background: false, fetcher: provider,
    locations: { node: process.execPath, bridge: resolve('../02-产物/23-构建与归档/build/mcp.mjs') },
  });
  const origin = await app.listen();
  await writeFile(join(data, '.runtime.json'), JSON.stringify({ url: origin, key: app.key }));
  const workerProcesses = [];
  t.after(async () => {
    for (const child of workerProcesses) if (child.exitCode === null) child.kill();
    resume();
    for (const id of app.flows.jobs.keys()) app.flows.stop(id, OWNER);
    await app.close();
    local.closeAllConnections();
    await new Promise((resolve) => local.close(resolve));
  });

  async function request(path, method = 'GET', body, auth = { key: app.key }) {
    const response = await fetch(origin + '/api' + path, {
      method, headers: {
        Authorization: 'Bearer ' + auth.key,
        ...(auth.clientId && { 'X-AgentTB-Client': auth.clientId }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  async function asset(name, type, runner) {
    const created = (await app.catalog.create({ name, type }, OWNER)).assets[0];
    app.catalog.update(created.id, { revision: created.revision, runner, trusted: true }, OWNER);
    return created.id;
  }
  function worker(id, kind) {
    app.harnesses.save({ id, name: id, kind }, OWNER);
    return app.harnesses.issueKey(id);
  }
  const codex = worker('app_codex', 'codex');
  const hermes = worker('app_hermes', 'hermes');
  const loopback = await asset('本机模型测试服务', 'api', {
    kind: 'http', method: 'POST', url: 'http://127.0.0.1:' + local.address().port + '/v1/chat/completions',
  });
  const remote = await asset('云端模型测试端点', 'api', { kind: 'http', method: 'POST', url: cloud });
  const automation = await asset('自动整理', 'automation', {
    kind: 'http', method: 'POST', url: 'http://127.0.0.1:' + local.address().port + '/normalize',
  });
  const child = app.flows.save({
    name: '工具流校对', kind: 'tools',
    nodes: [queue('review', 'output', { value: '{{input.text}}' })], edges: [],
  }, OWNER);
  const flow = app.flows.save({
    name: '多执行端编排', kind: 'workflow',
    nodes: [
      queue('input', 'input', { value: { text: '' } }),
      queue('local', 'model', { assetId: loopback, model: 'local-model', prompt: '提纲', input: '{{nodes.input.text}}' }),
      queue('cloud', 'model', { assetId: remote, model: 'cloud-model', prompt: '检查', input: '{{nodes.input.text}}' }),
      queue('codex', 'harness', { hostId: codex.clientId, prompt: '编辑', input: '{{nodes.local.text}}', timeoutSeconds: 10 }),
      queue('hermes', 'harness', { hostId: hermes.clientId, prompt: '核对', input: '{{nodes.cloud.text}}', timeoutSeconds: 10 }),
      queue('clean', 'automation', { assetId: automation, args: { text: '  {{nodes.codex.text}}  ' } }),
      queue('tool', 'tool', { assetId: automation, args: { text: '  {{nodes.hermes.text}}  ' } }),
      queue('subflow', 'flow', { flowId: child.id, version: child.revision, inputs: { text: '{{nodes.clean}}/{{nodes.tool}}' } }),
      queue('final', 'output', { value: '{{nodes.subflow.review}}' }),
    ],
    edges: [link('input', 'local'), link('input', 'cloud'), link('local', 'codex'), link('cloud', 'hermes'),
      link('codex', 'clean'), link('hermes', 'tool'), link('clean', 'subflow'), link('tool', 'subflow'), link('subflow', 'final')],
  }, OWNER);
  assert.equal((await request('/flows/' + child.id + '/schedule')).status, 422);
  assert.equal((await request('/flows/' + flow.id + '/schedule')).body.enabled, false);
  assert.equal((await request('/flows/' + flow.id + '/schedule', 'GET', undefined, codex)).status, 403);
  assert.equal((await request('/workers/claim', 'POST', {})).status, 403);

  const start = await request('/flows/' + flow.id + '/run', 'POST', { inputs: { text: '样稿' } });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const fixture = join(data, 'worker-fixture.mjs');
  await writeFile(fixture, [
    "import { writeFile, stat } from 'node:fs/promises';",
    "import { setTimeout as wait } from 'node:timers/promises';",
    "let text = ''; for await (const chunk of process.stdin) text += chunk;",
    "const { nodeId, input, prompt } = JSON.parse(text);",
    "await writeFile(nodeId + '.ready', JSON.stringify({ input, prompt }));",
    "for (let i = 0; i < 400 && !await stat('release-workers').catch(() => null); i++) await wait(25);",
    "process.stdout.write(JSON.stringify({ text: nodeId === 'codex' ? '已编辑' : '已核对' }));",
  ].join('\n'));
  function startWorker(auth) {
    const child = spawn(process.execPath, [
      resolve('../02-产物/23-构建与归档/build/cli.mjs'), 'worker', '--no-start', '--data', data, '--client', auth.clientId,
      '--adapter', 'custom', '--command', fixture, '--cwd', data,
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, AGENTTB_CLIENT_KEY: auth.key }, windowsHide: true });
    let diagnostics = '';
    child.stderr.on('data', (chunk) => { diagnostics += chunk; });
    child.on('error', (error) => { diagnostics += error.message; });
    workerProcesses.push(child);
    return () => diagnostics;
  }
  const diagnostics = [startWorker(codex), startWorker(hermes)];
  let jobs = [];
  for (let index = 0; index < 180; index++) {
    jobs = app.store.list('workerJob').filter(({ runId }) => runId === start.body.id);
    if (await stat(join(data, 'codex.ready')).catch(() => null) &&
      await stat(join(data, 'hermes.ready')).catch(() => null)) break;
    await wait(30);
  }
  assert.equal(jobs.filter(({ status }) => status === 'claimed').length, 2, diagnostics.map((read) => read()).join('\n'));
  const [edit, review] = [jobs.find(({ nodeId }) => nodeId === 'codex'), jobs.find(({ nodeId }) => nodeId === 'hermes')];
  assert.equal(edit.input, 'answer-local-model');
  assert.equal(review.input, 'answer-cloud-model');
  assert.deepEqual(calls.map(({ body }) => body.model).sort(), ['cloud-model', 'local-model']);
  assert.ok(calls.every(({ body }) => !body.stream && body.messages[0].content.includes('样稿')));
  assert.equal((await request('/workers/' + edit.id + '/complete', 'POST', {
    leaseToken: 'x'.repeat(43), ok: true, result: { text: 'wrong' },
  }, hermes)).status, 404);
  await writeFile(join(data, 'release-workers'), '');
  t.diagnostic('Local and simulated cloud models overlapped. Both Harness processes reached the barrier before either returned.');
  const run = await app.flows.wait(start.body.id, OWNER);
  assert.equal(run.status, 'success', JSON.stringify(run));
  assert.equal(run.outputs.final, '已编辑/已核对');
  assert.ok(app.flows.listRuns(OWNER).some(({ flowId, parentId, version }) =>
    flowId === child.id && parentId === run.id && version === child.revision));

  const schedule = await request('/flows/' + flow.id + '/schedule', 'PATCH', {
    enabled: true, intervalMinutes: 10, inputs: { text: '定时版' },
  });
  assert.equal(schedule.status, 200, JSON.stringify(schedule.body));
  assert.equal(schedule.body.revision, flow.revision);
  const edited = app.flows.save({ ...flow, edges: [], nodes: [queue('other', 'output', { value: 'unscheduled' })] }, OWNER);
  assert.ok(edited.revision > flow.revision);
  await request('/settings', 'PATCH', { offline: true });
  const due = Date.parse(schedule.body.nextAt);
  app.schedules.tick(due - 1);
  assert.equal((await request('/flows/' + flow.id + '/schedule')).body.lastRunId, '');
  app.schedules.tick(due);
  const state = (await request('/flows/' + flow.id + '/schedule')).body;
  assert.ok(state.lastRunId);
  app.schedules.tick(due);
  assert.equal((await request('/flows/' + flow.id + '/schedule')).body.lastRunId, state.lastRunId);
  const offline = await app.flows.wait(state.lastRunId, OWNER);
  assert.equal(offline.status, 'failed');
  assert.equal(offline.version, flow.revision);
  assert.match(offline.error, /离线/);
  assert.equal(calls.filter(({ url }) => url === cloud).length, 1);
});

test('the real application background timer runs a saved workflow at its due time', { timeout: 18_000 }, async (t) => {
  await mkdir(base, { recursive: true });
  const data = await mkdtemp(join(base, 'timer-'));
  const app = await createApp({ data, publicRoot, seed: false });
  await app.listen();
  t.after(() => app.close());
  const flow = app.flows.save({
    name: '周期生成工作流', kind: 'workflow', nodes: [queue('report', 'output', { value: '{{input.value}}' })], edges: [],
  }, OWNER);
  app.schedules.save(flow.id, { enabled: true, intervalMinutes: 1, inputs: { value: '定时执行完成' } }, OWNER, Date.now() - 60_000);
  let schedule;
  for (let index = 0; index < 125; index++) {
    schedule = app.schedules.get(flow.id, OWNER);
    if (schedule.lastRunId) break;
    await wait(120);
  }
  assert.ok(schedule.lastRunId, 'The regular background tick should have started a due workflow');
  const run = await app.flows.wait(schedule.lastRunId, OWNER);
  assert.equal(run.status, 'success');
  assert.equal(run.actor, '工作流定时触发');
  assert.equal(run.outputs.report, '定时执行完成');
});
