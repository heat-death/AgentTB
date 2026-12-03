import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { compileGraph, Flows } from '../server/flows.mjs';
import { conditionPorts } from '../shared/catalog.mjs';
import { OWNER } from '../server/seed.mjs';
import { Store } from '../server/store.mjs';

const flowRoot = resolve('../02-产物/23-构建与归档', 'v03', 'agent-workflow-fixtures');

async function fixture(t, runtime = {}, coordinator = {}) {
  await mkdir(flowRoot, { recursive: true });
  const store = new Store(await mkdtemp(join(flowRoot, 'temporary-')));
  t.after(() => store.close());
  return { store, flows: new Flows(store, runtime, coordinator) };
}

function node(id, type, config = {}) {
  return { id, type, config };
}

function edge(source, target, sourceHandle = 'out') {
  return { id: [source, target, sourceHandle].join('_'), source, target, sourceHandle };
}

const modelConfig = { assetId: 'model_api', model: 'local-model', prompt: 'Process {{input.title}}' };
const harnessConfig = { hostId: 'fixture_host', prompt: 'Review {{input.title}}' };

test('Agent Workflow runs parallel branches, limits their data and joins Tools Use Flow, automation and tools', { timeout: 4000 }, async (t) => {
  const modelEntered = Promise.withResolvers();
  const harnessEntered = Promise.withResolvers();
  const releaseModel = Promise.withResolvers();
  const calls = [];
  const { store, flows } = await fixture(t, {
    async run(assetId, args, actor, meta) {
      calls.push({ assetId, args, actor, meta });
      return { assetId, ...args };
    },
  }, {
    async model(config, actor, { signal }) {
      assert.equal(actor.id, OWNER.id);
      assert.equal(config.prompt, 'Process this');
      assert.equal(config.model, 'local-model');
      assert.equal(signal.aborted, false);
      config.input.quantity.value = -1;
      modelEntered.resolve();
      await releaseModel.promise;
      return { chosen: true, summary: 'draft' };
    },
    async harness(config) {
      harnessEntered.resolve();
      assert.equal(config.prompt, 'Review this');
      assert.equal(config.input.quantity.value, 62);
      return 'checked';
    },
  });
  store.put('asset', 'routine', { id: 'routine', type: 'automation', enabled: true, archived: false, scopes: null });
  const child = flows.save({
    name: 'Tools routine', nodes: [node('entry', 'input'), node('exit', 'output', { value: '{{nodes.entry}}' })],
    edges: [edge('entry', 'exit')],
  }, OWNER);
  flows.save({
    ...child, nodes: [node('entry', 'input'), node('exit', 'output', { value: 'new version' })],
  }, OWNER);
  const graph = flows.save({
    kind: 'workflow', name: 'Coordinated review',
    nodes: [
      node('source', 'input', { value: { title: 'this', quantity: { value: 62 } } }),
      node('draft', 'model', modelConfig),
      node('review', 'harness', harnessConfig),
      node('predicate', 'condition', { value: '{{previous.chosen}}' }),
      node('tools', 'flow', { flowId: child.id, version: child.revision, inputs: {
        summary: '{{nodes.draft.summary}}', unrelated: '{{nodes.review}}', quantity: '{{nodes.source.quantity.value}}',
      } }),
      node('wrong_branch', 'tool', { assetId: 'unused' }),
      node('publish', 'automation', { assetId: 'routine', args: '{{incoming}}' }),
      node('tool', 'tool', { assetId: 'direct', args: '{{previous}}' }),
      node('result', 'output'),
    ],
    edges: [
      edge('source', 'draft'), edge('source', 'review'), edge('draft', 'predicate'),
      edge('predicate', 'tools', 'true'), edge('predicate', 'wrong_branch', 'false'),
      edge('tools', 'publish'), edge('wrong_branch', 'publish'), edge('review', 'publish'),
      edge('publish', 'tool'), edge('tool', 'result'),
    ],
  }, OWNER);
  const { id } = flows.start(graph.id, { title: 'this' }, OWNER);
  await Promise.all([modelEntered.promise, harnessEntered.promise]);
  assert.deepEqual(calls, []);
  releaseModel.resolve();

  const run = await flows.wait(id, OWNER);
  assert.equal(run.status, 'success');
  assert.equal(run.kind, 'workflow');
  assert.equal(run.nodes.find(({ id }) => id === 'wrong_branch').status, 'skipped');
  assert.equal(run.nodes.find(({ id }) => id === 'draft').type, 'model');
  assert.deepEqual(calls.map(({ assetId }) => assetId), ['routine', 'direct']);
  assert.deepEqual(calls[0].args, { tools: { exit: { summary: 'draft', unrelated: null, quantity: 62 } }, review: 'checked' });
  assert.equal(calls[0].meta.runId, id);
  assert.equal(run.outputs.result.assetId, 'routine');
  const childRun = flows.listRuns(OWNER).find(({ parentId }) => parentId === id);
  assert.equal(childRun.version, child.revision);
  assert.equal(childRun.kind, 'tools');
});

test('Workflow stop and downstream errors settle active branches without executing later nodes', { timeout: 4000 }, async (t) => {
  for (const mode of ['stop', 'shutdown', 'fail']) {
    const started = Promise.withResolvers();
    const workerFailure = Promise.withResolvers();
    let called = false;
    const coordinator = {
      async model(config, actor, { signal }) {
        started.resolve();
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
      async harness() {
        await workerFailure.promise;
        throw new Error('worker error');
      },
    };
    const { store, flows } = await fixture(t, { run: () => { called = true; } }, coordinator);
    const nodes = [node('slow', 'model', modelConfig), node('next', 'tool', { assetId: 'direct' })];
    const edges = [edge('slow', 'next')];
    if (mode === 'fail') {
      nodes.push(node('worker', 'harness', harnessConfig));
      edges.push(edge('worker', 'next'));
    }
    const graph = flows.save({ kind: 'workflow', name: 'Abort coordination', nodes, edges }, OWNER);
    const { id } = flows.start(graph.id, {}, OWNER);
    await started.promise;
    if (mode === 'stop') {
      assert.throws(() => flows.stop(id, { role: 'agent', id: 'different' }), { code: 'run_denied' });
      assert.deepEqual(flows.stop(id, OWNER), { stopping: true });
    } else if (mode === 'shutdown') {
      flows.stopWorkflows();
    } else {
      workerFailure.resolve();
    }
    const result = await flows.wait(id, OWNER);
    assert.equal(result.status, mode === 'fail' ? 'failed' : 'cancelled');
    assert.equal(result.nodes.find(({ id }) => id === 'slow').status, 'cancelled');
    if (mode === 'fail') {
      assert.equal(result.error, 'worker error');
      assert.equal(result.nodes.find(({ id }) => id === 'worker').status, 'failed');
    }
    assert.ok(result.finishedAt);
    assert.equal(called, false);
    assert.equal(store.events({ category: 'call' }).find(({ runId }) => runId === id).status, result.status);
  }
});

test('condition nodes route by ordered named cases and the fallback while legacy ports still work', async (t) => {
  const { flows } = await fixture(t);
  const predicate = node('choose', 'condition', {
    value: '{{input.quantity}}', fallbackLabel: '一般',
    branches: [
      { id: 'priority', label: '优先', operator: 'equals', compare: true, value: '{{input.priority}}' },
      { id: 'large', label: '大批量', operator: 'at_least', compare: 10 },
      { id: 'tiny', label: '小批量', operator: 'less', compare: 2 },
    ],
  });
  const variant = { kind: 'workflow', name: '按数量选路径',
    nodes: [predicate, ...['priority', 'large', 'tiny', 'default'].map((id) => node(id, 'output', { value: '{{previous}}' }))],
    edges: [edge('choose', 'priority', 'priority'), edge('choose', 'large', 'large'),
      edge('choose', 'tiny', 'tiny'), edge('choose', 'default', 'false')],
  };
  const saved = flows.save(variant, OWNER);
  assert.deepEqual(conditionPorts(saved.nodes[0].config),
    [{ id: 'priority', label: '优先' }, { id: 'large', label: '大批量' }, { id: 'tiny', label: '小批量' }, { id: 'false', label: '一般' }]);
  for (const [inputs, selected, value] of [
    [{ quantity: 12, priority: true }, 'priority', true],
    [{ quantity: 10 }, 'large', 10],
    [{ quantity: 1 }, 'tiny', 1],
    [{ quantity: 5 }, 'default', 5],
  ]) {
    const started = flows.start(saved.id, inputs, OWNER);
    const run = await flows.wait(started.id, OWNER);
    assert.equal(run.status, 'success');
    assert.deepEqual(run.outputs, { [selected]: value });
    assert.equal(run.nodes.find(({ id }) => id === 'choose').branch, selected === 'default' ? 'false' : selected);
    assert.equal(run.nodes.filter(({ status }) => status === 'skipped').length, 3);
  }
  const [priority, large, tiny] = predicate.config.branches;
  const reconfigured = {
    ...saved, nodes: [{ ...predicate, config: { ...predicate.config, branches: [large, priority, tiny] } }, ...saved.nodes.slice(1)],
  };
  const reloaded = flows.save(reconfigured, OWNER);
  const started = flows.start(reloaded.id, { quantity: 12, priority: true }, OWNER);
  assert.deepEqual((await flows.wait(started.id, OWNER)).outputs, { large: 12 });
  assert.throws(() => compileGraph({ ...variant, edges: [edge('choose', 'tiny', 'removed')] }), { code: 'branch_port' });
  assert.throws(() => compileGraph({ ...variant, nodes: [{ ...predicate, config: { branches: [priority, priority] } }] }),
    { code: 'condition_handle' });

  const legacy = flows.save({ name: '原有真假分支', nodes: [
    node('test', 'condition', { value: '{{input.value}}', operator: 'equals', compare: null }),
    node('yes', 'output', { value: 'truth' }), node('no', 'output', { value: 'false' }),
  ], edges: [{ id: 'yes', source: 'test', target: 'yes' }, edge('test', 'no', 'false')] }, OWNER);
  for (const [value, expected] of [[null, { yes: 'truth' }], [true, { no: 'false' }]]) {
    const start = flows.start(legacy.id, { value }, OWNER);
    assert.deepEqual((await flows.wait(start.id, OWNER)).outputs, expected);
  }
});

test('a timer starts only its reachable paths, ignores unrelated entry nodes and forwards its input', async (t) => {
  const { flows } = await fixture(t, { async run() { throw new Error('timer runs no tool'); } });
  const timer = node('timer', 'automation', { mode: 'trigger' });
  const graph = { kind: 'workflow', name: '自动化入口', nodes: [
    timer, node('other_timer', 'automation', { mode: 'trigger' }), node('other', 'input'),
    node('merge', 'template', { text: '{{incoming}}' }), node('result', 'output'),
    node('second', 'output', { value: 'other' }),
  ], edges: [edge('timer', 'merge'), edge('other', 'merge'), edge('merge', 'result'), edge('other_timer', 'second')] };
  const saved = flows.save(graph, OWNER);
  assert.deepEqual(flows.validate(saved, OWNER).warnings, []);
  const started = flows.start(saved.id, { name: '定时整理' }, OWNER, { triggerNodeId: timer.id });
  const run = await flows.wait(started.id, OWNER);
  assert.equal(run.status, 'success');
  assert.equal(run.triggerNodeId, timer.id);
  assert.deepEqual(run.nodes.map(({ id }) => id), ['timer', 'merge', 'result']);
  assert.deepEqual(run.outputs, { result: { timer: { name: '定时整理' } } });
  assert.throws(() => flows.start(saved.id, {}, OWNER, { triggerNodeId: 'other' }), { code: 'workflow_trigger' });
  assert.throws(() => compileGraph({ ...graph, edges: [edge('other', 'timer')] }), { code: 'trigger_incoming' });
});

test('Tools Use Flow keeps legacy node semantics and rejects Agent Workflow composition', async (t) => {
  const { flows } = await fixture(t);
  const agentNode = node('model', 'model', modelConfig);
  assert.throws(() => compileGraph({ nodes: [agentNode], edges: [] }), { code: 'workflow_node_required' });
  const child = flows.save({ kind: 'workflow', name: 'Agent Workflow', nodes: [node('output', 'output')], edges: [] }, OWNER);
  for (const kind of ['tools', 'workflow']) {
    const flow = flows.save({
      kind, name: 'Subflow composition', nodes: [node('subflow', 'flow', { flowId: child.id }), node('output', 'output')],
      edges: [edge('subflow', 'output')],
    }, OWNER);
    assert.match(flows.validate(flow, OWNER).warnings[0].message, /Tools Use Flow/);
    const { id } = flows.start(flow.id, {}, OWNER);
    const result = await flows.wait(id, OWNER);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /Tools Use Flow/);
  }
});
