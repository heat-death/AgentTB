import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { GitHub, parseGitHub } from '../server/github.mjs';
import { Store } from '../server/store.mjs';
import { OWNER } from '../server/seed.mjs';
import { digest, packZip, unpackZip } from '../server/files.mjs';
import { compileGraph } from '../server/flows.mjs';
import { callStdioMcp } from '../server/protocol.mjs';

const suite = resolve('../02-产物/23-构建与归档', 'test-runs');
const publicRoot = resolve('../02-产物/23-构建与归档/build', 'public');
const text = (value) => Buffer.from(value, 'utf8');
const json = (value) => JSON.stringify(value, null, 2);
const sha = (value) => value.repeat(40);

async function fresh(t, options = {}) {
  await mkdir(suite, { recursive: true });
  const data = await mkdtemp(join(suite, 'agenttb-'));
  const app = await createApp({ data, publicRoot, seed: false, background: false, ...options,
    locations: { node: process.execPath, bridge: resolve('../02-产物/23-构建与归档/build', 'mcp.mjs') } });
  const origin = await app.listen();
  await writeFile(join(data, '.runtime.json'), json({ url: origin, key: app.key }));
  t.after(() => app.close());
  async function request(path, method = 'GET', body, auth = null, headers = {}) {
    const identity = auth ?? { key: app.key };
    const response = await fetch(origin + '/api' + path, {
      method, headers: {
        ...(identity.key ? { Authorization: 'Bearer ' + identity.key } : {}),
        ...(identity.clientId ? { 'X-AgentTB-Client': identity.clientId } : {}),
        ...(body === undefined ? {} : { 'Content-Type': Buffer.isBuffer(body) || body instanceof Uint8Array ? 'application/zip' : 'application/json' }),
        ...headers,
      },
      body: body === undefined || Buffer.isBuffer(body) || body instanceof Uint8Array ? body : json(body),
    });
    const raw = /application\/json/.test(response.headers.get('content-type') ?? '') ? await response.json() :
      Buffer.from(await response.arrayBuffer());
    return { status: response.status, body: raw, headers: response.headers };
  }
  return { ...app, data, request, origin };
}

function graphNode(id, type, config = {}) {
  return { id, type, title: id, position: { x: 0, y: 0 }, config };
}

function graphEdge(source, target, sourceHandle) {
  return { id: source + '_' + target, source, target, sourceHandle };
}

async function manual(app, data = {}) {
  const response = await app.request('/assets', 'POST', {
    name: '测试技能', type: 'skill', description: '测试本地持久化',
    file: 'SKILL.md', content: '---\nname: qa-source\ndescription: local fixture\n---\n\n原始正文\n',
    ...data,
  });
  assert.equal(response.status, 200, json(response.body));
  return response.body.assets[0];
}

async function profile(app, id, name = id) {
  const saved = await app.request('/harnesses', 'POST', { id, name });
  assert.equal(saved.status, 200);
  const auth = await app.request('/harnesses/' + id + '/credential', 'POST', {});
  assert.equal(auth.status, 200);
  return auth.body;
}

async function run(app, id, inputs = {}, auth = null) {
  const created = await app.request('/flows/' + id + '/run', 'POST', { inputs }, auth);
  assert.equal(created.status, 200, json(created.body));
  return app.flows.wait(created.body.id, auth ? { role: 'agent', id: auth.clientId, name: auth.name } : OWNER);
}

function githubFake() {
  let version = sha('a');
  const calls = [];
  const versions = {
    [sha('a')]: [
      ['skills/story/SKILL.md', text('---\nname: storyboard\n---\n\n版本 A')],
      ['gallery/source/dolly.md', text('---\nname: dolly\n一句话: 推进镜头配方\n---\n')],
      ['gallery/media/poster/dolly.png', Buffer.from([137, 80, 78, 71])],
    ],
    [sha('b')]: [
      ['skills/story/SKILL.md', text('---\nname: storyboard\n---\n\n版本 B')],
      ['gallery/source/dolly.md', text('---\nname: dolly\n一句话: 推进镜头配方\n---\n')],
      ['gallery/media/poster/dolly.png', Buffer.from([137, 80, 78, 71])],
      ['plugin.json', text('{"name":"qa-pack"}')],
    ],
  };
  const github = new GitHub(async (url) => {
    calls.push(url.toString());
    if (url.pathname.includes('/commits')) {
      return Response.json(url.pathname.endsWith('/commits') ? [{ sha: version }] : { sha: version });
    }
    const requested = url.pathname.split('/').at(-1);
    if (url.pathname.includes('/zipball/') && versions[requested]) {
      return new Response(packZip(versions[requested].map(([key, value]) => ['fake-' + requested + '/' + key, value])));
    }
    return new Response(null, { status: 404 });
  });
  return { github, calls, setVersion: (value) => { version = value; } };
}

test('GitHub associations follow and update the same local asset, with preview, history and rollback', async (t) => {
  let head = sha('a');
  let resolves = 0;
  const github = {
    async resolve(source) {
      assert.equal(source.repo, 'skills');
      assert.equal(source.ref, 'main');
      resolves++;
      return { version: head };
    },
    async download(source, version) {
      assert.equal(source.path, 'skills/sample');
      const files = version === sha('c') ? [['OTHER.md', text('changed layout')]] :
        [['SKILL.md', text('---\nname: qa-source\ndescription: local fixture\n---\n\n' + version)]];
      return { files, checksum: digest(files[0][1]) };
    },
  };
  const app = await fresh(t, { github });
  const asset = await manual(app);
  const secondary = await manual(app, { name: '同仓库第二项' });
  const source = '/sources/' + asset.packageId;
  const address = 'https://github.com/owner/skills/tree/main/skills/sample';
  const secondAddress = 'https://github.com/owner/skills/tree/main/skills/other';
  const linked = await app.request(source + '/upstream', 'POST', { url: address });
  assert.equal(linked.status, 200);
  assert.equal(linked.body.githubLinked, true);
  assert.equal(linked.body.url, address);
  assert.equal(linked.body.needsUpstreamAdoption, true);
  await app.request('/sources/' + secondary.packageId + '/upstream', 'POST', { url: secondAddress });
  const rejection = await app.request(source + '/upstream', 'POST', { url: 'https://example.org/owner/tool' });
  assert.equal(rejection.status, 400);

  const scan = await app.request('/updates', 'POST', { action: 'apply' });
  assert.equal(scan.status, 200);
  assert.equal(resolves, 1);
  assert.deepEqual(scan.body.map((item) => item.status), ['available', 'available']);
  const pending = await app.request(source + '/apply', 'POST', {});
  assert.equal(pending.status, 409);
  assert.equal(pending.body.code, 'upstream_adoption_required');
  const difference = (await app.request(source + '/compare', 'POST', {})).body;
  assert.deepEqual(difference.changed, ['SKILL.md']);
  const adopted = await app.request(source + '/apply', 'POST', { adoptVersion: difference.version });
  assert.equal(adopted.status, 200);
  assert.equal(adopted.body.assets.length, 1);
  assert.equal(adopted.body.assets[0].id, asset.id);
  assert.equal(adopted.body.source.needsUpstreamAdoption, false);
  assert.equal(adopted.body.source.versions.length, 2);

  head = sha('b');
  const applyLater = await app.request('/updates', 'POST', { action: 'apply' });
  assert.equal(applyLater.body.find((item) => item.id === asset.packageId).status, 'updated');
  assert.equal(applyLater.body.find((item) => item.id === secondary.packageId).status, 'available');
  const installed = await app.request('/assets/' + asset.id + '/text');
  assert.match(installed.body.content, /bbb/);

  head = sha('c');
  const incompatible = await app.request('/updates', 'POST', { action: 'apply' });
  assert.equal(incompatible.body.find((item) => item.id === asset.packageId).code, 'upstream_layout_mismatch');
  assert.match((await app.request('/assets/' + asset.id + '/text')).body.content, /bbb/);

  const bundle = await app.request('/portable/export?mode=references');
  const insideZip = new Map(unpackZip(bundle.body));
  const manifest = JSON.parse(Buffer.from(insideZip.get('manifest.json')).toString());
  assert.equal(manifest.packages.find((item) => item.id === asset.packageId).source.url, address);
  const receiver = await fresh(t, { github });
  const restored = await receiver.request('/portable/import', 'POST', bundle.body);
  assert.equal(restored.status, 200);
  const receiverAsset = (await receiver.request('/assets/' + asset.id)).body;
  assert.equal(receiverAsset.source.githubLinked, true);
  assert.equal(receiverAsset.source.needsUpstreamAdoption, false);

  const rolled = await app.request(source + '/rollback', 'POST', { snapshot: adopted.body.source.versions[0].id });
  assert.equal(rolled.status, 200);
  assert.equal(rolled.body.needsUpstreamAdoption, true);
  assert.match((await app.request('/assets/' + asset.id + '/text')).body.content, /原始正文/);
  const schedule = await app.request('/settings', 'PATCH', { updateMode: 'check', updateScope: 'all', updateInterval: 60 });
  assert.equal(schedule.body.updateScope, 'all');
  const cleared = await app.request(source + '/upstream', 'POST', { url: '' });
  assert.equal(cleared.body.githubLinked, false);
  assert.match((await app.request('/assets/' + asset.id + '/text')).body.content, /原始正文/);
});

test('local copy, text overlay, versions, archive and linked-source protection survive reopening SQLite', async (t) => {
  const app = await fresh(t);
  const source = join(app.data, '自研资料');
  await mkdir(source);
  const real = join(source, 'SKILL.md');
  const template = '---\nname: local-qa\ndescription: 测试资产\n---\n\n原本';
  await writeFile(real, template);
  const imported = await app.request('/import/local', 'POST', { path: source, mode: 'copy' });
  assert.equal(imported.status, 200);
  const asset = imported.body.assets[0];
  assert.equal(asset.type, 'skill');
  assert.equal(asset.description, '测试资产');
  const loaded = await app.request('/assets/' + asset.id + '/text');
  assert.equal(loaded.body.content, template);
  const edited = await app.request('/assets/' + asset.id + '/text', 'PUT', {
    revision: asset.revision, path: 'SKILL.md', content: '保存在库内的一次微调',
  });
  assert.equal(edited.status, 200);
  assert.equal((await app.request('/assets/' + asset.id + '/text')).body.content, '保存在库内的一次微调');
  assert.equal(await readFile(real, 'utf8'), template);
  assert.equal((await app.request('/assets/' + asset.id, 'PATCH', { revision: 1, name: '过期编辑' })).status, 409);
  assert.equal((await app.request('/assets/' + asset.id + '/text?path=..%2Fsecrets.txt')).status, 400);
  const archived = await app.request('/assets/' + asset.id, 'PATCH', { revision: edited.body.revision, archived: true });
  assert.equal((await app.request('/assets')).body.length, 0);
  assert.equal((await app.request('/assets?archived=true')).body[0].id, asset.id);
  const restored = await app.request('/assets/' + asset.id, 'PATCH', { revision: archived.body.revision, archived: false });
  assert.equal(restored.status, 200);
  const linked = await app.request('/import/local', 'POST', { path: real, mode: 'link', type: 'skill' });
  assert.equal(linked.status, 200);
  assert.equal((await app.request('/assets/' + linked.body.assets[0].id + '/text', 'PUT',
    { revision: 1, path: 'SKILL.md', content: '不得写入' })).body.code, 'read_only');
  const second = new Store(app.data);
  try {
    assert.equal(second.get('asset', asset.id).name, asset.name);
    assert.equal(Object.keys(second.get('asset', asset.id).overlays).length, 1);
  } finally { second.close(); }
});

test('GitHub compound import, dedup, update preview, edit conflict and rollback use one shared download per version', async (t) => {
  const git = githubFake();
  const app = await fresh(t, { github: git.github });
  const url = 'https://github.com/demo/shot-library';
  const created = await app.request('/import/github', 'POST', { url });
  assert.equal(created.status, 200, json(created.body));
  assert.deepEqual(created.body.assets.map((asset) => asset.type).sort(), ['shot', 'skill']);
  assert.equal(created.body.assets.find((asset) => asset.type === 'shot').cover, 'gallery/media/poster/dolly.png');
  const again = await app.request('/import/github', 'POST', { url });
  assert.equal(again.body.reused, true);
  assert.equal(git.calls.filter((url) => url.includes('/zipball/')).length, 1);
  const skill = created.body.assets.find((asset) => asset.type === 'skill');
  const source = created.body.source.id;
  assert.equal((await app.request('/assets/' + skill.id + '/text', 'PUT', {
    revision: skill.revision, path: skill.file, content: '本地定制版本',
  })).status, 200);
  git.setVersion(sha('b'));
  const check = await app.request('/updates', 'POST', { action: 'check' });
  assert.equal(check.body[0].status, 'available');
  const diff = await app.request('/sources/' + source + '/compare', 'POST', {});
  assert.deepEqual(diff.body.added, ['plugin.json']);
  assert.deepEqual(diff.body.conflicts, [skill.file]);
  const conflict = await app.request('/sources/' + source + '/apply', 'POST', {});
  assert.equal(conflict.status, 409);
  const applied = await app.request('/sources/' + source + '/apply', 'POST', { conflict: 'keep' });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.source.version, sha('b'));
  assert.equal(applied.body.assets.find((asset) => asset.type === 'plugin').name, 'plugin');
  assert.equal((await app.request('/assets/' + skill.id + '/text')).body.content, '本地定制版本');
  assert.equal(git.calls.filter((url) => url.includes('/zipball/')).length, 2);
  const rollback = await app.request('/sources/' + source + '/rollback', 'POST', { snapshot: applied.body.source.versions[0].id });
  assert.equal(rollback.body.version, sha('a'));
  const missingPlugin = (await app.request('/assets?type=plugin')).body[0];
  assert.equal(missingPlugin.available, false);
  assert.equal(missingPlugin.missing, true);
  await app.request('/settings', 'PATCH', { offline: true });
  assert.equal((await app.request('/sources/' + source + '/check', 'POST', {})).body.code, 'offline');
});

test('real local Node and MCP calls respect client permissions and record successes, denials and local identity', async (t) => {
  const app = await fresh(t, { seed: true });
  const first = await profile(app, 'client_a', '客户端甲');
  const second = await profile(app, 'client_b', '客户端乙');
  const entry = await app.request('/assets/builtin_text_mcp');
  const limited = await app.request('/assets/builtin_text_mcp', 'PATCH', { revision: entry.body.revision, scopes: [first.clientId] });
  assert.equal(limited.status, 200);
  const input = { args: { text: '一\n二\n三\n四' } };
  const allow = await app.request('/assets/builtin_text_mcp/run', 'POST', input, first);
  assert.equal(allow.status, 200, json(allow.body));
  assert.deepEqual(allow.body.result, { lines: 4, excerpt: ['一', '二', '三'] });
  assert.equal((await app.request('/assets/builtin_text_mcp/run', 'POST', input, second)).status, 403);
  assert.equal((await app.request('/assets', 'GET', undefined, second)).body.some((asset) => asset.id === 'builtin_text_mcp'), false);
  assert.equal((await app.request('/assets/builtin_text_mcp', 'PATCH', { revision: 2, enabled: true }, second)).status, 403);
  assert.equal((await app.request('/bootstrap', 'GET', undefined, {})).status, 401);
  assert.equal((await app.request('/assets', 'GET', undefined, null, { Origin: 'https://outside.example' })).status, 403);
  const events = (await app.request('/events?asset=builtin_text_mcp')).body;
  assert.deepEqual(events.map((item) => [item.actor, item.status]), [['客户端乙', 'denied'], ['客户端甲', 'success']]);
  const off = await app.request('/assets/builtin_text_mcp', 'PATCH', { revision: limited.body.revision, enabled: false });
  assert.equal(off.status, 200);
  assert.equal((await app.request('/assets/builtin_text_mcp/run', 'POST', input, first)).status, 403);
});

test('the workspace shows current graph geometry and keeps full-size media reads out of tool shelves', async (t) => {
  const app = await fresh(t, { seed: true });
  const flow = (await app.request('/flows/storyboard_demo')).body;
  const bootstrap = (await app.request('/bootstrap')).body;
  const preview = bootstrap.flows.find((entry) => entry.id === flow.id).preview;
  assert.deepEqual(preview.nodes, flow.nodes.map(({ id, type, position }) => ({ id, type, x: position.x, y: position.y })));
  assert.deepEqual(preview.edges, flow.edges.map(({ source, target, sourceHandle }) => ({ source, target, sourceHandle })));
  assert.equal((await app.request('/flows')).body[0].preview, undefined);
  const edited = { ...flow, nodes: flow.nodes.map((node, i) => i ? node : { ...node, position: { x: -220, y: 740 } }) };
  assert.equal((await app.request('/flows/' + flow.id, 'PUT', edited)).status, 200);
  const freshPreview = (await app.request('/bootstrap')).body.flows.find((entry) => entry.id === flow.id).preview;
  assert.equal(freshPreview.nodes[0].x, -220);
  assert.equal(freshPreview.nodes[0].y, 740);
  const small = await app.request('/assets/story_shot/raw?path=preview.webp&view=card');
  assert.equal(small.status, 200);
  assert.equal(small.headers.get('content-type'), 'image/webp');
  const largeFile = join(app.data, 'large-cover.png');
  await writeFile(largeFile, Buffer.alloc(4 * 1024 * 1024 + 1));
  const item = (await app.request('/import/local', 'POST', { path: largeFile, mode: 'link', type: 'media' })).body.assets[0];
  assert.equal((await app.request('/assets/' + item.id + '/raw?path=large-cover.png&view=card')).status, 204);
  const full = await app.request('/assets/' + item.id + '/raw?path=large-cover.png', 'GET', undefined, null, { Range: 'bytes=0-7' });
  assert.equal(full.status, 206);
  assert.equal(full.body.length, 8);
});

test('a loopback HTTP API operates offline; configured remote calls are denied without making requests', async (t) => {
  const localApi = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ got: JSON.parse(Buffer.concat(data).toString('utf8')).message }));
  });
  await new Promise((resolve) => localApi.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => localApi.close(resolve)));
  const app = await fresh(t);
  const tool = await manual(app, { name: 'API 工作流节点', type: 'api' });
  await app.request('/settings', 'PATCH', { offline: true });
  const runner = { kind: 'http', method: 'POST', url: 'http://127.0.0.1:' + localApi.address().port + '/echo' };
  const configured = await app.request('/assets/' + tool.id, 'PATCH', { revision: tool.revision, runner, trusted: true });
  assert.equal(configured.status, 200);
  const local = await app.request('/assets/' + tool.id + '/run', 'POST', { args: { message: '离线测试' } });
  assert.deepEqual(local.body.result, { got: '离线测试' });
  await app.request('/assets/' + tool.id, 'PATCH', {
    revision: configured.body.revision, runner: { ...runner, url: 'https://example.com/fixture' }, trusted: true,
  });
  const denied = await app.request('/assets/' + tool.id + '/run', 'POST', { args: {} });
  assert.equal(denied.body.code, 'offline');
});

test('credentialed HTTP actions accept paths on the configured service and decline mismatched origins before loading credentials', async (t) => {
  const calls = [];
  const credentialName = 'AGENTTB_REVIEW_TOKEN_' + process.pid;
  const previous = process.env[credentialName];
  t.after(() => {
    if (previous === undefined) delete process.env[credentialName];
    else process.env[credentialName] = previous;
  });
  const app = await fresh(t, { fetcher: async (url, request) => {
    calls.push({ url: url.href, credentialAttached: request.headers.Authorization === 'Bearer local-fixture' });
    return Response.json({ ok: true });
  } });
  const connection = await manual(app, { name: '目录连接', type: 'connection' });
  const save = await app.request('/assets/' + connection.id, 'PATCH', {
    revision: connection.revision, connection: { baseUrl: 'https://library.example/api/', tokenEnv: credentialName },
  });
  assert.equal(save.status, 200);
  const asset = await manual(app, { type: 'api', name: '目录查询' });
  const configured = await app.request('/assets/' + asset.id, 'PATCH', { revision: asset.revision, trusted: true,
    runner: { kind: 'http', method: 'GET', connectionId: connection.id, url: '{{args.path}}' } });
  assert.equal(configured.status, 200);
  const request = (path) => app.request('/assets/' + asset.id + '/run', 'POST', { args: { path } });
  assert.equal((await request('https://other.example/items')).body.code, 'connection_origin');
  assert.deepEqual(calls, []);
  process.env[credentialName] = 'local-fixture';
  assert.equal((await request('items')).status, 200);
  assert.deepEqual(calls, [{ url: 'https://library.example/api/items', credentialAttached: true }]);
});

test('workflow branches, local file output, history and lossless human/Agent conflict handling', async (t) => {
  const app = await fresh(t, { seed: true });
  await app.request('/settings', 'PATCH', { offline: true });
  const result = await run(app, 'storyboard_demo', { title: '用户项目' });
  assert.equal(result.status, 'success', result.error);
  assert.match(result.outputs.save, /用户项目.*分镜清单/);
  const generated = await app.request('/runs/' + result.id + '/download?file=' + encodeURIComponent('分镜清单.md'));
  assert.equal(generated.status, 200);
  assert.match(generated.body.toString('utf8'), /3\. 特写/);
  const first = await profile(app, 'editing_agent', '编辑 Agent');
  const draft = {
    name: '条件测试', nodes: [
      graphNode('input', 'input', { value: { accept: false } }),
      graphNode('cond', 'condition', { value: '{{nodes.input.accept}}', operator: 'truthy' }),
      graphNode('accept', 'output', { value: '采用' }),
      graphNode('reject', 'output', { value: '跳过' }),
    ], edges: [graphEdge('input', 'cond'), graphEdge('cond', 'accept', 'true'), graphEdge('cond', 'reject', 'false')],
  };
  const created = await app.request('/flows', 'POST', draft, first);
  assert.equal(created.status, 200);
  const id = created.body.id;
  assert.deepEqual(created.body.scopes, [first.clientId]);
  const a = await run(app, id, { accept: true }, first);
  assert.equal(a.outputs.accept, '采用');
  assert.equal(a.nodes.find((node) => node.id === 'reject').status, 'skipped');
  const b = await run(app, id, { accept: false }, first);
  assert.equal(b.outputs.reject, '跳过');
  const human = await app.request('/flows/' + id, 'PUT', { ...created.body, name: '人类修改' });
  assert.equal(human.body.revision, 2);
  const collision = await app.request('/flows/' + id, 'PUT', { ...created.body, name: 'Agent 草稿' }, first);
  assert.equal(collision.status, 409);
  assert.equal((await app.request('/flows/' + id)).body.name, '人类修改');
  const history = await app.request('/flows/' + id + '/history');
  assert.equal(history.body.drafts[0].name, 'Agent 草稿');
  assert.equal((await app.request('/flows/' + id + '/revision?version=1')).body.name, '条件测试');
  const restored = await app.request('/flows/' + id + '/restore', 'POST', { revision: 2, draftId: collision.body.details.draftId });
  assert.equal(restored.body.name, 'Agent 草稿');
  assert.equal(restored.body.revision, 3);
  const looping = { nodes: [graphNode('a', 'template'), graphNode('b', 'template')], edges: [graphEdge('a', 'b'), graphEdge('b', 'a')] };
  assert.throws(() => compileGraph(looping), /循环/);
});

test('one offline library synchronizes two isolated skill directories and preserves independently modified destinations', async (t) => {
  const app = await fresh(t);
  await app.request('/settings', 'PATCH', { offline: true });
  const asset = await manual(app, { name: '计划验证' });
  const first = await profile(app, 'workspace_a');
  const second = await profile(app, 'workspace_b');
  const publish = (id) => app.request('/harnesses/' + id + '/sync', 'POST', {});
  const a = await publish(first.clientId);
  const b = await publish(second.clientId);
  const firstFile = join(a.body.destination, 'qa-source', 'SKILL.md');
  const secondFile = join(b.body.destination, 'qa-source', 'SKILL.md');
  assert.equal(await readFile(firstFile, 'utf8'), await readFile(secondFile, 'utf8'));
  const update = await app.request('/assets/' + asset.id + '/text', 'PUT', {
    revision: asset.revision, path: 'SKILL.md', content: '来自唯一来源的新内容',
  });
  assert.equal(update.status, 200);
  await publish(first.clientId);
  await publish(second.clientId);
  assert.equal(await readFile(firstFile, 'utf8'), '来自唯一来源的新内容');
  assert.equal(await readFile(secondFile, 'utf8'), '来自唯一来源的新内容');
  await writeFile(secondFile, '外部修改必须保留');
  const status = await app.request('/assets/' + asset.id, 'PATCH', { revision: update.body.revision, enabled: false });
  assert.equal(status.status, 200);
  const detached = await publish(first.clientId);
  assert.equal(detached.body.results[0].action, 'detach');
  await assert.rejects(() => stat(firstFile), { code: 'ENOENT' });
  const collision = await publish(second.clientId);
  assert.equal(collision.body.results[0].action, 'conflict');
  assert.equal(await readFile(secondFile, 'utf8'), '外部修改必须保留');
});

test('portable reference pack preserves commit, local changes and scopes and restores content on a new library path', async (t) => {
  const git = githubFake();
  const source = await fresh(t, { github: git.github });
  const local = await manual(source);
  const entry = await source.request('/import/github', 'POST', { url: 'https://github.com/demo/pack' });
  assert.equal(entry.status, 200);
  const reference = entry.body.assets.find((asset) => asset.type === 'skill');
  await source.request('/assets/' + reference.id + '/text', 'PUT', { revision: 1, path: reference.file, content: '迁移后仍有本地修改' });
  const scope = await source.request('/assets/' + local.id, 'PATCH', { revision: 1, scopes: ['internal'] });
  assert.equal(scope.status, 200);
  const exported = await source.request('/portable/export?mode=references');
  assert.equal(exported.status, 200);
  const registry = new Map(unpackZip(exported.body));
  const manifest = JSON.parse(Buffer.from(registry.get('manifest.json')).toString('utf8'));
  const pinned = manifest.packages.find((pkg) => pkg.source.kind === 'github');
  assert.equal(pinned.version, sha('a'));
  assert.equal(pinned.available, false);
  assert.equal(manifest.assets.find((item) => item.id === local.id).scopes[0], 'internal');
  assert.equal(JSON.stringify(manifest).includes(source.data), false);
  const target = await fresh(t, { github: git.github });
  const imported = await target.request('/portable/import', 'POST', exported.body);
  assert.equal(imported.status, 200, json(imported.body));
  assert.equal((await target.request('/assets/' + local.id + '/text')).body.content.includes('原始正文'), true);
  assert.equal((await target.request('/assets/' + reference.id)).body.available, false);
  git.setVersion(sha('b'));
  const restored = await target.request('/sources/' + pinned.id + '/restore', 'POST', {});
  assert.equal(restored.status, 200, json(restored.body));
  assert.equal(restored.body.source.version, sha('a'));
  assert.equal((await target.request('/assets/' + reference.id + '/text')).body.content, '迁移后仍有本地修改');
});

test('anonymous GitHub rate limit falls back to the public commit feed and commit-pinned content', async (t) => {
  const publicFallback = await fresh(t, { github: new GitHub(async (url) => {
    const seen = url.toString();
    if (url.hostname === 'api.github.com') return new Response(null, { status: 403 });
    if (url.pathname.endsWith('.atom')) return new Response('<feed><entry><id>tag:github.com,2008:Grit::Commit/' + sha('c') + '</id></entry></feed>');
    if (url.hostname === 'raw.githubusercontent.com') {
      assert(url.pathname.includes(sha('c')));
      return new Response('# public scene');
    }
    if (url.hostname === 'codeload.github.com') {
      assert(url.pathname.endsWith(sha('c')));
      return new Response(packZip([['repo-snapshot/a.md', text('# A')]]));
    }
    throw new Error('unexpected public request ' + seen);
  }) });
  const pinned = await publicFallback.request('/import/github', 'POST', {
    url: 'https://github.com/public/project/blob/main/shots/demo.md', type: 'shot',
  });
  assert.equal(pinned.status, 200, json(pinned.body));
  assert.equal(pinned.body.source.version, sha('c'));
  assert.equal((await publicFallback.request('/assets/' + pinned.body.assets[0].id + '/text')).body.content, '# public scene');
  const folder = await publicFallback.request('/import/github', 'POST', { url: 'https://github.com/public/project' });
  assert.equal(folder.status, 200, json(folder.body));
  assert.equal(folder.body.source.version, sha('c'));
});

test('timer applies updates only to opted-in sources and refreshes opted-in workspaces', async (t) => {
  const git = githubFake();
  const app = await fresh(t, { github: git.github, background: true });
  const start = await app.request('/import/github', 'POST', { url: 'https://github.com/demo/auto', autoUpdate: true });
  const manualSource = await app.request('/import/github', 'POST', { url: 'https://github.com/demo/manual' });
  assert.equal(start.status, 200);
  assert.equal(manualSource.status, 200);
  const added = await app.request('/harnesses', 'POST', { id: 'auto_target', name: '本地定时工作区', autoSync: true });
  assert.equal(added.status, 200);
  await app.request('/settings', 'PATCH', { updateMode: 'apply', autoSync: true, updateInterval: 5 });
  git.setVersion(sha('b'));
  const deadline = Date.now() + 16_500;
  let updated = false;
  let synced = false;
  while (Date.now() < deadline) {
    const source = app.store.get('package', start.body.source.id);
    const records = app.store.events({ category: 'library' });
    updated = source.version === sha('b');
    synced = records.some((event) => event.action === 'sync_harness' && event.status === 'success');
    if (updated && synced) break;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  assert.equal(updated, true);
  assert.equal(synced, true);
  assert.equal(app.store.get('package', manualSource.body.source.id).version, sha('a'));
});

test('timer follows all GitHub associations without adopting an unreviewed local snapshot', async (t) => {
  let downloads = 0;
  const github = {
    async resolve() { return { version: sha('a') }; },
    async download() { downloads++; throw new Error('Initial adoption requires review'); },
  };
  const app = await fresh(t, { github, background: true });
  const local = await manual(app);
  const source = '/sources/' + local.packageId;
  await app.request(source + '/upstream', 'POST', { url: 'https://github.com/owner/skills' });
  assert.equal(app.store.get('package', local.packageId).autoUpdate, false);
  await app.request('/settings', 'PATCH', { updateMode: 'apply', updateScope: 'all', updateInterval: 5 });
  const deadline = Date.now() + 16_500;
  while (Date.now() < deadline && !app.store.get('package', local.packageId).pendingVersion) {
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  const checked = app.store.get('package', local.packageId);
  assert.equal(checked.pendingVersion, sha('a'));
  assert.equal(checked.version, 'local.1');
  assert.equal(downloads, 0);
});

test('Streamable HTTP MCP exchanges JSON-RPC and parses a real event-stream response', async (t) => {
  let sessionCalls = 0;
  const protocol = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'MCP-Session-Id': 'agenttb-fixture' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } }));
      return;
    }
    if (req.headers['mcp-session-id'] !== 'agenttb-fixture') {
      res.writeHead(400); res.end(); return;
    }
    sessionCalls += 1;
    if (request.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('event: message\n' + 'data: ' + JSON.stringify({ jsonrpc: '2.0', id: request.id,
      result: { structuredContent: { echoed: request.params.arguments.text } } }) + '\n\n');
  });
  await new Promise((resolve) => protocol.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => protocol.close(resolve)));
  const app = await fresh(t);
  const tool = await manual(app, { name: 'HTTP MCP', type: 'mcp' });
  const runner = { kind: 'mcp', url: 'http://127.0.0.1:' + protocol.address().port + '/mcp', tool: 'echo' };
  assert.equal((await app.request('/assets/' + tool.id, 'PATCH', { revision: tool.revision, runner, trusted: true })).status, 200);
  const result = await app.request('/assets/' + tool.id + '/run', 'POST', { args: { text: '真实 SSE' } });
  assert.deepEqual(result.body.result, { echoed: '真实 SSE' });
  assert.equal(sessionCalls, 2);
});

test('compiled Agent bridge searches, builds, saves and invokes a flow over stdio', async (t) => {
  const app = await fresh(t, { seed: true });
  const identity = await profile(app, 'test_bridge', 'Agent 共编验证');
  const proc = spawn(process.execPath, [
    resolve('../02-产物/23-构建与归档/build', 'mcp.mjs'), '--data', app.data, '--client', identity.clientId,
  ], { env: { ...process.env, AGENTTB_CLIENT_KEY: identity.key }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  // The exact child owned by this test is closed by ending only its input stream.
  t.after(() => { proc.stdin.end(); });
  let number = 0;
  const pending = new Map();
  const input = createInterface({ input: proc.stdout });
  input.on('line', (line) => {
    const value = JSON.parse(line);
    pending.get(value.id)?.(value);
    pending.delete(value.id);
  });
  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++number;
      const timer = setTimeout(() => reject(Error('MCP response timed out')), 5000);
      pending.set(id, (value) => { clearTimeout(timer); resolve(value); });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async function tool(name, args = {}) {
    const reply = await rpc('tools/call', { name: 'agenttb_' + name, arguments: args });
    assert.equal(reply.result.isError, undefined, json(reply));
    return reply.result.structuredContent.result;
  }
  const hello = await rpc('initialize', { protocolVersion: '2025-11-25' });
  assert.equal(hello.result.serverInfo.name, 'AgentTB');
  assert.match(hello.result.instructions, /agenttb_workflow_design/);
  assert((await rpc('tools/list')).result.tools.some((item) => item.name === 'agenttb_save_flow'));
  const tools = await tool('search_assets', { type: 'script', q: '格式化' });
  const graph = {
    name: 'Agent 创作', nodes: [
      graphNode('invoke', 'tool', { assetId: tools[0].id, args: { value: { third: 3 } } }),
      graphNode('finish', 'output', { value: '{{previous}}' }),
    ], edges: [graphEdge('invoke', 'finish')],
  };
  const created = await tool('save_flow', { graph });
  const owner = await app.request('/flows/' + created.id, 'PUT', { ...created, name: '人类改过后的版本' });
  assert.equal(owner.status, 200);
  const read = await tool('get_flow', { id: created.id });
  assert.equal(read.name, '人类改过后的版本');
  const job = await tool('run_flow', { id: read.id });
  const done = await app.flows.wait(job.id, { role: 'agent', id: identity.clientId, name: identity.name });
  assert.equal(done.status, 'success');
  assert.equal(done.outputs.finish, '{\n  "third": 3\n}');
  assert.equal((await tool('get_run', { id: job.id })).version, 2);
});

test('a scoped Harness discovers authoring, fills a tool gap and runs the jointly edited workflow after approval', { timeout: 15000 }, async (t) => {
  const app = await fresh(t, { seed: true });
  const setup = await app.request('/harnesses/author', 'POST', { name: '自定义 Harness' });
  assert.equal(setup.status, 200);
  const identity = setup.body;
  const other = await profile(app, 'other_author');
  const mcp = JSON.parse(identity.json).mcpServers.agenttb;
  assert.ok(mcp.env.AGENTTB_CLIENT_KEY && !mcp.args.includes('--key'));
  assert.match(identity.toml, /\[mcp_servers.agenttb.env\]/);
  assert.equal((await app.request('/harnesses/author', 'POST', { name: '不可创建' }, identity)).status, 403);

  async function mcpCall(name, args = {}) {
    return callStdioMcp(mcp.command, mcp.args, { cwd: app.data, env: { ...process.env, ...mcp.env } },
      'agenttb_' + name, args, 5000);
  }
  async function tool(name, args) {
    const reply = await mcpCall(name, args);
    assert.equal(reply.isError, undefined, json(reply.content));
    return reply.structuredContent?.result ?? JSON.parse(reply.content[0].text);
  }
  async function cli(command, ...args) {
    const { stdout } = await promisify(execFile)(identity.cli.command,
      [identity.cli.args[0], command, ...identity.cli.args.slice(1), '--no-start', ...args],
      { cwd: app.data, env: { ...process.env, ...mcp.env }, windowsHide: true, timeout: 6000 });
    return JSON.parse(stdout);
  }

  const guide = await tool('workflow_design');
  assert.equal(guide.client.id, identity.clientId);
  assert.deepEqual(await cli('workflow-design'), guide);
  assert.equal(compileGraph(guide.starter).edges.length, 1);
  const found = await tool('find_assets', { q: '文本清理', type: 'script' });
  const existing = found.items.find((item) => item.id === 'builtin_clean');
  assert.equal(existing.execution, 'builtin');
  assert.equal(existing.review, undefined);

  const marker = join(app.data, 'agent-script-executed.txt');
  const missed = await tool('find_assets', { q: '批量去重任务 QA', type: 'script' });
  assert.equal(missed.total, 0);
  const name = '批量去重任务 QA';
  const description = '输入 text 为多行文本，输出去重后的 lines 和 count。';
  const exampleArgs = { text: '苹果\n苹果\n梨' };
  const code = [
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync(" + json(marker) + ", 'ran');",
    "let raw = '';",
    "for await (const chunk of process.stdin) raw += chunk;",
    "const { text } = JSON.parse(raw);",
    "const lines = [...new Set(text.split('\\n'))];",
    "process.stdout.write(JSON.stringify({ lines, count: lines.length }));",
  ].join('\n');
  const invalid = await mcpCall('propose_tool', { name, description, code: 'const broken = ;' });
  assert.equal(invalid.isError, true);
  assert.equal(JSON.parse(invalid.content[0].text).code, 'script_syntax');
  const syntax = { name, description, code: guide.tools.script.example.code, exampleArgs };
  const proposal = await tool('propose_tool', syntax);
  assert.equal(proposal.execution.authorized, false);
  assert.equal(proposal.runner, undefined);
  assert.equal(proposal.authoring.canRevise, true);
  const asset = '/assets/' + proposal.id;
  assert.equal((await app.request(asset, 'GET', undefined, other)).status, 403);
  assert.equal((await app.request(asset, 'PATCH', { revision: proposal.revision, trusted: true }, identity)).status, 403);
  const revised = await tool('revise_tool', { id: proposal.id, revision: proposal.revision, code });
  assert.equal(revised.id, proposal.id);
  assert.equal(revised.revision, proposal.revision + 1);
  assert.deepEqual(revised.authoring.exampleArgs, exampleArgs);
  assert.equal((await tool('read_asset', { id: proposal.id })).result, code);
  const potential = await tool('find_assets', { q: name, type: 'script' });
  assert.equal(potential.items[0].review, true);
  assert.equal((await app.request(asset + '/run', 'POST', { args: exampleArgs }, identity)).body.code, 'untrusted_runner');
  assert.equal(await stat(marker).then(() => true, () => false), false);

  const graph = {
    kind: 'workflow', name: 'Agent 设计去重流程',
    nodes: [
      graphNode('input', 'input', { value: exampleArgs }),
      graphNode('normalize', 'tool', { assetId: existing.id, args: { value: '{{previous.text}}' } }),
      graphNode('dedupe', 'tool', { assetId: revised.id, args: { text: '{{previous}}' } }),
      graphNode('choice', 'condition', { value: '{{previous.count}}',
        branches: [{ id: 'batch', label: '多项', operator: 'at_least', compare: 2 }] }),
      graphNode('output', 'output', { value: '{{nodes.dedupe}}' }),
      graphNode('fallback', 'output', { value: '不足两项' }),
    ],
    edges: [graphEdge('input', 'normalize'), graphEdge('normalize', 'dedupe'), graphEdge('dedupe', 'choice'),
      graphEdge('choice', 'output', 'batch'), graphEdge('choice', 'fallback', 'false')],
  };
  const graphFile = join(app.data, 'graph.json');
  await writeFile(graphFile, json(graph));
  const pending = await cli('validate-flow', graphFile);
  assert.deepEqual(pending.warnings.map(({ nodeId, code }) => [nodeId, code]), [['dedupe', 'untrusted_runner']]);
  const saved = await tool('save_flow', { graph });
  assert.equal(app.flows.listRuns(OWNER).length, 0);
  assert.equal((await app.request('/flows/' + saved.id, 'GET', undefined, other)).status, 403);
  const human = await app.request('/flows/' + saved.id, 'PUT', { ...saved, name: '人和 Agent 共编的去重流程' });
  assert.equal(human.status, 200);
  assert.equal((await tool('get_flow', { id: saved.id })).name, human.body.name);
  assert.equal((await app.request(asset, 'PATCH', { revision: proposal.revision, trusted: true })).status, 409);
  const approved = await app.request(asset, 'PATCH', {
    revision: revised.revision, trusted: true, scopes: [identity.clientId, other.clientId],
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.execution.authorized, true);
  const overwrite = await mcpCall('revise_tool', { id: revised.id, revision: approved.body.revision, code });
  assert.equal(JSON.parse(overwrite.content[0].text).code, 'tool_revision_locked');
  const outsider = await app.request(asset + '/proposal', 'PUT', { revision: approved.body.revision, code }, other);
  assert.equal(outsider.body.code, 'tool_author_required');
  assert.deepEqual((await tool('validate_flow', { graph })).warnings, []);
  const started = await tool('run_flow', { id: saved.id, inputs: { text: '苹果  \n苹果\n梨\n\n' } });
  await app.flows.wait(started.id, OWNER);
  const run = await cli('run-status', started.id);
  assert.equal(run.status, 'success', json(run));
  assert.deepEqual(run.outputs, { output: { lines: ['苹果', '梨'], count: 2 } });
  assert.equal(await readFile(marker, 'utf8'), 'ran');

  const humanEdit = await app.request(asset + '/text', 'PUT', { revision: approved.body.revision, path: 'tool.mjs', content: code });
  assert.equal(humanEdit.body.execution.authorized, false);
  assert.equal((await app.request(asset + '/run', 'POST', { args: exampleArgs }, identity)).body.code, 'untrusted_runner');

  const portable = await app.request('/portable/export');
  const receiver = await fresh(t);
  const imported = await receiver.request('/portable/import', 'POST', portable.body);
  assert.equal(imported.status, 200, json(imported.body));
  const restored = receiver.catalog.list().find((item) => item.name === name);
  assert.deepEqual(restored.authoring.exampleArgs, exampleArgs);
  assert.equal(restored.authoring.by, identity.name);
  assert.equal(restored.execution.authorized, false);
  assert.equal(await receiver.runtime.read(restored.id, {}, OWNER), code);
});
