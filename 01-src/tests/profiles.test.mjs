import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { Store } from '../server/store.mjs';
import { OWNER } from '../server/seed.mjs';

async function fixture(t) {
  const output = resolve('../02-产物/23-构建与归档/test-runs');
  await mkdir(output, { recursive: true });
  const data = await mkdtemp(join(output, 'profiles-'));
  const app = await createApp({ data, seed: false, background: false, publicRoot: resolve('../02-产物/23-构建与归档/build/public') });
  t.after(() => app.close());
  const url = await app.listen();
  const owner = { Authorization: 'Bearer ' + app.key };
  async function request(path, method = 'GET', body, auth = owner) {
    const response = await fetch(url + '/api' + path, { method, headers: {
      ...auth, ...(body !== undefined && { 'Content-Type': 'application/json' }),
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  function harness(name) {
    const { id } = app.harnesses.save({ name }, OWNER);
    return { id, headers: { Authorization: 'Bearer ' + app.harnesses.issueKey(id).key, 'X-AgentTB-Client': id } };
  }
  async function asset(name, type, subtype, description) {
    const { assets } = await app.catalog.create({ name, type, subtype, description }, OWNER);
    return assets[0];
  }
  return { app, data, request, harness, asset };
}

test('role access uses the original asset permissions and only exposes paginated approved memory references', async (t) => {
  const { app, request, harness, asset } = await fixture(t);
  const first = harness('已绑定客户端');
  const second = harness('未绑定客户端');
  const [soul, rule, prompt, script, shared1, shared2, secret] = await Promise.all([
    asset('编辑人格', 'prompt', 'identity'), asset('常驻规则', 'rule', 'global'),
    asset('写作提示词', 'prompt', 'prompt'), asset('文本处理', 'script', ''),
    asset('共用项目记忆 A', 'knowledge', 'memory', '历史决策'),
    asset('共用项目记忆 B', 'knowledge', 'memory', '当前决策'),
    asset('未授权记忆名称', 'knowledge', 'memory', '未授权记忆概要'),
  ]);
  for (const entry of [shared1, shared2]) {
    app.catalog.update(entry.id, { revision: entry.revision, scopes: [first.id] }, OWNER);
  }
  const drafted = {
    name: '视频策划', description: '负责视频策划和项目接续', harnessIds: [first.id],
    soulId: soul.id, ruleIds: [rule.id], promptIds: [prompt.id], toolIds: [script.id],
    memoryIds: [shared1.id, secret.id, shared2.id, shared1.id],
  };
  assert.equal((await request('/profiles', 'POST', drafted, first.headers)).status, 403);
  const saved = await request('/profiles', 'POST', drafted);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.memoryIds, [shared1.id, secret.id, shared2.id]);
  assert.equal(saved.body.revision, 1);
  const path = '/profiles/' + saved.body.id;
  assert.deepEqual((await request('/profiles', 'GET', undefined, second.headers)).body, []);
  assert.equal((await request(path + '/context', 'GET', undefined, second.headers)).status, 404);
  const list = await request('/profiles', 'GET', undefined, first.headers);
  assert.deepEqual(list.body, [{ id: saved.body.id, name: drafted.name, description: drafted.description, revision: 1 }]);
  const detail = await request(path, 'GET', undefined, first.headers);
  assert.deepEqual(detail.body.memoryIds, [shared1.id, shared2.id]);
  assert.equal(Object.hasOwn(detail.body, 'harnessIds'), false);
  const page = await request(path + '/context?q=' + encodeURIComponent('项目 决策') + '&limit=1', 'GET', undefined, first.headers);
  assert.equal(page.status, 200);
  assert.equal(page.body.soul.id, soul.id);
  assert.equal(page.body.rules[0].id, rule.id);
  assert.equal(page.body.prompts[0].id, prompt.id);
  assert.equal(page.body.tools[0].id, script.id);
  assert.equal(page.body.memory.total, 2);
  assert.equal(page.body.memory.items[0].id, shared1.id);
  assert.equal(page.body.memory.nextOffset, 1);
  assert.ok(!JSON.stringify(page.body).includes(secret.id));
  assert.ok(!JSON.stringify(page.body).includes(secret.name));
  const next = await request(path + '/context?q=' + encodeURIComponent('项目 决策') + '&limit=1&offset=1', 'GET', undefined, first.headers);
  assert.equal(next.body.memory.items[0].id, shared2.id);
  assert.equal(next.body.memory.nextOffset, null);
  assert.equal((await request('/assets/' + secret.id + '/read', 'POST', {}, first.headers)).status, 403);
  const visibleFile = await request('/assets/' + shared1.id + '/read', 'POST', {}, first.headers);
  assert.equal(visibleFile.status, 200);
  assert.match(visibleFile.body.result, /共用项目记忆 A/);
  const fresh = app.catalog.asset(shared1.id, OWNER);
  app.catalog.update(shared1.id, { revision: fresh.revision, scopes: [] }, OWNER);
  const afterRevocation = await request(path + '/context', 'GET', undefined, first.headers);
  assert.equal(afterRevocation.body.memory.total, 1);
  assert.equal(afterRevocation.body.memory.items[0].id, shared2.id);
  assert.deepEqual(app.catalog.asset(secret.id, OWNER).scopes, []);
});

test('owners can revise, archive and restore durable profiles while keeping stale links repairable', async (t) => {
  const { app, data, request, harness, asset } = await fixture(t);
  const client = harness('当前角色客户端');
  const oldTool = await asset('已失效脚本', 'script', '');
  const memory = await asset('长期记忆', 'knowledge', 'memory');
  const wrongSoul = await request('/profiles', 'POST', { name: '无效角色', soulId: memory.id });
  assert.equal(wrongSoul.status, 422);
  assert.equal(wrongSoul.body.code, 'profile_reference_invalid');
  const wrongClient = await request('/profiles', 'POST', { name: '无效角色', harnessIds: ['not_registered'] });
  assert.equal(wrongClient.status, 422);
  const result = await request('/profiles', 'POST', { name: '剪辑助手', toolIds: [oldTool.id], harnessIds: [client.id] });
  const profile = result.body;
  const path = '/profiles/' + profile.id;
  assert.equal(result.status, 200);
  const stale = await request(path, 'PATCH', { revision: 0, name: '不应覆盖' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'revision_conflict');
  assert.equal((await request(path, 'PATCH', { revision: 1, name: '越权修改' }, client.headers)).status, 403);
  app.catalog.update(oldTool.id, { revision: oldTool.revision, archived: true }, OWNER);
  const repaired = await request(path, 'PATCH', { revision: 1, name: '剪辑执行', toolIds: [oldTool.id] });
  assert.equal(repaired.status, 200);
  assert.deepEqual(repaired.body.toolIds, [oldTool.id]);
  const linked = await request(path + '/context', 'GET', undefined, client.headers);
  assert.deepEqual(linked.body.tools, []);
  const archived = await request(path, 'PATCH', { revision: 2, archived: true });
  assert.equal(archived.status, 200);
  assert.deepEqual((await request('/profiles')).body, []);
  assert.equal((await request('/profiles?archived=true')).body[0].id, profile.id);
  assert.deepEqual((await request('/profiles?archived=true', 'GET', undefined, client.headers)).body, []);
  assert.equal((await request(path, 'GET', undefined, client.headers)).status, 404);
  const restored = await request(path, 'PATCH', { revision: 3, archived: false, toolIds: [] });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.revision, 4);
  assert.equal((await request(path, 'GET', undefined, client.headers)).status, 200);
  const disk = new Store(data);
  try {
    assert.deepEqual(disk.get('profile', profile.id), restored.body);
  } finally {
    disk.close();
  }
});
