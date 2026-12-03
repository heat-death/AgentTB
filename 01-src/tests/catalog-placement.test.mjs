import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.mjs';
import { OWNER } from '../server/seed.mjs';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { callStdioMcp } from '../server/protocol.mjs';
import { validatePlacementPath } from '../server/installations.mjs';

async function fixture(t, seed = false) {
  const root = resolve('../02-产物/23-构建与归档/test-runs');
  await mkdir(root, { recursive: true });
  const work = await mkdtemp(join(root, 'catalog-placement-')),
    data = join(work, 'Library'),
    home = join(work, 'home');
  await mkdir(home);
  const dist = resolve('../02-产物/23-构建与归档/build'),
    bridge = join(dist, 'mcp.mjs');
  const app = await createApp({
    data,
    native: { home },
    seed,
    background: false,
    publicRoot: join(dist, 'public'),
    locations: { node: process.execPath, bridge },
  });
  const url = await app.listen();
  await writeFile(join(data, '.runtime.json'), JSON.stringify({ url, key: app.key }));
  t.after(() => app.close());
  async function api(path, method = 'GET', body, identity) {
    const r = await fetch(url + '/api' + path, {
      method,
      headers: {
        authorization: 'Bearer ' + (identity?.key || app.key),
        ...(identity && { 'X-AgentTB-Client': identity.clientId }),
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await r.json();
    if (!r.ok) throw Object.assign(Error(result.error), { code: result.code, status: r.status });
    return result;
  }
  const add = async (name, type = 'script', extra = {}) =>
    (await api('/assets', 'POST', { name, type, ...extra })).assets[0];
  const patch = async (id, fields) =>
    api('/assets/' + id, 'PATCH', { revision: app.catalog.asset(id, OWNER).revision, ...fields });
  return { ...app, work, data, bridge, api, add, patch };
}
test('an authorized agent browses a paginated hierarchy, shortlists whole Chinese tasks and compares only visible records', async (t) => {
  const app = await fixture(t, true),
    h = app.harnesses.save({ name: '目录测试' }, OWNER),
    identity = app.harnesses.issueKey(h.id);
  const query = (body) => app.api('/catalog', 'POST', body, identity);
  const secret = await app.add('私有分镜记录', 'knowledge', { subtype: 'memory' });
  const root = await query({});
  assert.equal(root.level, 'groups');
  assert.ok(root.items.some((i) => i.id === 'automations'));
  assert.ok(!JSON.stringify(root).includes(secret.name));
  const shelves = await query({ group: 'tools' });
  assert.ok(shelves.items.some((s) => s.id === 'skill'));
  const facets = await query({ group: 'tools', shelf: 'skill' });
  assert.ok(facets.items.some((s) => s.id === 'video'));
  assert.ok(
    (await query({ group: 'tools', shelf: 'skill', purpose: 'video' })).items.some((s) => s.id === 'story_skill')
  );
  const ranked = await query({ q: '把这段产品介绍拆成六个镜头给剪辑师' });
  assert.ok(ranked.items.slice(0, 3).some((s) => s.id === 'story_cli'));
  const first = await query({ items: true, limit: 1 });
  const second = await query({ items: true, limit: 1, offset: first.nextOffset });
  assert.notEqual(first.items[0].id, second.items[0].id);
  const compare = await query({ ids: ['story_cli', secret.id, 'flow:storyboard_demo'] });
  assert.deepEqual(
    compare.items.map((r) => r.id),
    ['story_cli', 'flow:storyboard_demo']
  );
  assert.equal(compare.items[0].tool, 'use_story_cli');
  assert.equal(compare.items[1].open, 'agenttb_get_flow');
  await app.patch('story_cli', { scopes: [] });
  assert.equal((await query({ ids: ['story_cli'] })).items.length, 0);
  const rpc = await callStdioMcp(
    process.execPath,
    [app.bridge, '--data', app.data, '--client', identity.clientId],
    { env: { ...process.env, AGENTTB_CLIENT_KEY: identity.key } },
    'agenttb_catalog',
    { q: '分镜' },
    7500
  );
  assert.equal(rpc.isError, undefined);
  assert.equal(rpc.structuredContent, undefined);
  assert.ok(JSON.parse(rpc.content[0].text).items.some((r) => r.id === 'story_skill'));
});
test('optional and required components keep separate semantics, permit sharing and reject cycles including on a nested branch', async (t) => {
  const app = await fixture(t);
  const a = await app.add('主工具'),
    b = await app.add('格式组件', 'library'),
    c = await app.add('格式引擎', 'engine'),
    d = await app.add('第二个主工具');
  await app.patch(a.id, { optionalComponents: [b.id] });
  await app.patch(b.id, { dependencies: [c.id] });
  await app.patch(d.id, { dependencies: [b.id] });
  await assert.rejects(app.patch(c.id, { dependencies: [a.id] }), { code: 'component_cycle' });
  await assert.rejects(app.patch(a.id, { dependencies: [b.id] }), { code: 'component_duplicate' });
  const relations = await app.api('/assets/' + a.id + '/relations');
  assert.deepEqual(
    relations.components.children.map((r) => [r.id, r.kind, r.children]),
    [[b.id, 'optional', 1]]
  );
  const back = (await app.api('/assets/' + b.id + '/relations')).dependents;
  assert.ok(back.some((r) => r.id === a.id && r.kinds.includes('optional')));
  assert.ok((await app.api('/assets/' + b.id + '/removal')).dependents.some((r) => r.id === a.id));
  await app.patch(b.id, { enabled: false });
  assert.ok((await app.api('/assets/' + a.id + '/readiness')).ready);
  assert.equal((await app.api('/assets/' + d.id + '/readiness')).ready, false);
  const zip = await exportLibrary(app.store, app.catalog, 'full', OWNER),
    receiver = await fixture(t);
  await importLibrary(receiver.store, receiver.catalog, zip, OWNER);
  await importLibrary(receiver.store, receiver.catalog, zip, OWNER);
  const copied = receiver.store.list('asset').find((r) => r.name === a.name && r.id !== a.id),
    child = receiver.store.list('asset').find((r) => r.name === b.name && r.id !== b.id);
  assert.deepEqual(copied.optionalComponents, [child.id]);
  assert.notEqual(child.id, b.id);
});
test('project reuse, actual version drift, machine-specific placement and forgetting preserve external files', async (t) => {
  const app = await fixture(t);
  const asset = await app.add('项目库', 'library', {
    file: 'package.json',
    content: '{"name":"qa-example","version":"1.0.0"}',
  });
  const api = (action, body) => app.api('/assets/' + asset.id + '/' + action, body ? 'POST' : 'GET', body);
  const project = join(app.work, '现有项目'),
    pkg = join(project, 'node_modules', 'qa-example');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(project, 'package.json'), '{"name":"qa","dependencies":{"qa-example":"1.0.0"}}');
  await writeFile(join(pkg, 'package.json'), '{"name":"qa-example","version":"1.0.0"}');
  assert.equal((await api('placement')).policy.mode, 'project');
  const input = { mode: 'project', target: project };
  const plan = await api('install-plan', input);
  assert.equal(plan.action, 'associate');
  await writeFile(
    join(project, 'package.json'),
    '{"name":"qa","private":true,"dependencies":{"qa-example":"1.0.0"}}'
  );
  await assert.rejects(api('install-apply', { ...input, ticket: plan.ticket }), { code: 'install_plan_changed' });
  const fresh = await api('install-plan', input),
    saved = await api('install-apply', { ...input, ticket: fresh.ticket });
  assert.equal(saved.locations[0].valid, true);
  await writeFile(join(pkg, 'package.json'), '{"name":"qa-example","version":"1.1.0"}');
  assert.equal((await api('placement')).locations[0].valid, false);
  await api('forget-location', { id: saved.locations[0].id });
  assert.equal((await api('placement')).locations.length, 0);
  assert.ok(await stat(join(pkg, 'package.json')));
  const policy = { mode: 'external', drive: 'C', asciiOnly: true, noSpaces: true };
  await app.patch(asset.id, { installPolicy: policy });
  assert.throws(() => validatePlacementPath('D:/Tools', policy), {
    code: process.platform === 'win32' ? 'install_drive' : 'install_path',
  });
  if (process.platform === 'win32') {
    assert.throws(() => validatePlacementPath('C:/工具', policy), { code: 'install_ascii' });
    assert.throws(() => validatePlacementPath('C:/two words', policy), { code: 'install_spaces' });
  }
  const zip = await exportLibrary(app.store, app.catalog, 'full', OWNER),
    receiver = await fixture(t);
  await importLibrary(receiver.store, receiver.catalog, zip, OWNER);
  const portable = receiver.store.list('asset').find((r) => r.name === asset.name);
  assert.equal(portable.installPolicy.drive, 'C');
  assert.deepEqual(receiver.store.list('installation'), []);
});

test('GitHub reference deploys directly to a new external location, which can be verified offline without a central snapshot', async (t) => {
  const app = await fixture(t),
    sha = 'b'.repeat(40);
  let downloads = 0;
  app.catalog.github = {
    async resolve() {
      return { version: sha };
    },
    async download() {
      downloads++;
      return {
        files: [
          ['readme.md', Buffer.from('sample')],
          ['presets/theme.json', Buffer.from('{"width":20}')],
        ],
      };
    },
  };
  const entry = (
    await app.api('/import/github', 'POST', {
      url: 'https://github.com/example/portable-preset',
      mode: 'reference',
      type: 'template',
    })
  ).assets[0];
  const target = join(app.work, 'portable', 'example'),
    input = { target, mode: 'directory' },
    base = '/assets/' + entry.id;
  const plan = await app.api(base + '/install-plan', 'POST', input);
  assert.equal(plan.action, 'downloadDirectory');
  assert.equal(downloads, 0);
  const state = await app.api(base + '/install-apply', 'POST', { ...input, ticket: plan.ticket });
  assert.equal(state.locations[0].version, sha);
  assert.equal(state.source, 'reference');
  assert.ok(!app.catalog.packageFor(app.catalog.asset(entry.id, OWNER)).snapshot);
  assert.equal(await readFile(join(target, 'presets', 'theme.json'), 'utf8'), '{"width":20}');
  app.store.put('settings', 'main', { ...app.store.settings(), offline: true });
  const reuse = await app.api(base + '/install-plan', 'POST', input);
  assert.equal(reuse.action, 'use');
  assert.equal(downloads, 1);
});

test('source declarations are evidence, can be reopened offline, and do not automatically install children', async (t) => {
  const app = await fixture(t);
  const pkg = await app.add('有来源清单的引擎', 'engine', {
    file: 'package.json',
    content: JSON.stringify({
      name: 'qa-engine',
      engines: { node: '>=24' },
      optionalDependencies: { 'theme-pack': '1.2.0' },
    }),
  });
  const data = await app.api('/assets/' + pkg.id + '/component-declarations', 'POST', {});
  assert.deepEqual(data.items, [
    { name: 'node', range: '>=24', kind: 'required' },
    { name: 'theme-pack', range: '1.2.0', kind: 'optional' },
  ]);
  assert.match(data.source, /package.json/);
  assert.equal((await app.api('/assets/' + pkg.id + '/relations')).components.children.length, 0);
  const target = join(app.work, 'vendor', 'engine.exe');
  const plan = await app.api('/assets/' + pkg.id + '/install-plan', 'POST', { mode: 'external', target });
  assert.equal(plan.action, 'vendor');
  await assert.rejects(
    app.api('/assets/' + pkg.id + '/install-apply', 'POST', { mode: 'external', target, ticket: plan.ticket }),
    { code: 'external_not_installed' }
  );
  assert.equal((await app.api('/assets/' + pkg.id + '/placement')).locations.length, 0);
  await assert.rejects(app.listen(6000), { code: 'browser_port' });
});
test('verified project installation satisfies only its owning project and required descendants propagate missing status', async (t) => {
  const app = await fixture(t);
  const lib = await app.add('qa 项目库', 'library', {
    file: 'package.json',
    content: '{"name":"only-here","version":"1.0.0"}',
  });
  const a = await app.add('parent'),
    b = await app.add('child');
  await app.patch(a.id, { dependencies: [b.id] });
  await app.patch(b.id, { dependencies: [lib.id] });
  const p = join(app.work, 'project'),
    m = join(p, 'node_modules', 'only-here');
  await mkdir(m, { recursive: true });
  await writeFile(join(p, 'package.json'), '{"dependencies":{"only-here":"1.0.0"}}');
  await writeFile(join(m, 'package.json'), '{"name":"only-here","version":"1.0.0"}');
  const input = { target: p, mode: 'project' },
    plan = await app.api('/assets/' + lib.id + '/install-plan', 'POST', input);
  await app.api('/assets/' + lib.id + '/install-apply', 'POST', { ...input, ticket: plan.ticket });
  assert.equal((await app.runtime.readiness(a.id, OWNER)).ready, false);
  assert.equal((await app.runtime.readiness(a.id, OWNER, p)).ready, true);
  assert.equal((await app.runtime.readiness(a.id, OWNER, app.work)).ready, false);
  await app.patch(lib.id, { enabled: false });
  assert.equal((await app.runtime.readiness(a.id, OWNER, p)).ready, false);
});

test('public component manifests use a pinned raw file and remain available when offline', async (t) => {
  const app = await fixture(t),
    sha = 'c'.repeat(40);
  const asset = (
    await app.catalog.create({ name: 'metadata-only', type: 'engine', file: 'index.md', content: '索引' }, OWNER, {
      source: { kind: 'feishu', url: 'https://github.com/example/engine' },
    })
  ).assets[0];
  let called = 0;
  app.catalog.github = {
    async resolve() {
      return { version: sha };
    },
    async request(url, token) {
      called++;
      assert.equal(token, '');
      assert.equal(url, 'https://raw.githubusercontent.com/example/engine/' + sha + '/package.json');
      return '{"engines":{"node":">=24"}}';
    },
  };
  const endpoint = '/assets/' + asset.id + '/component-declarations';
  const fresh = await app.api(endpoint, 'POST', {});
  assert.equal(fresh.items[0].name, 'node');
  app.store.put('settings', 'main', { ...app.store.settings(), offline: true });
  assert.equal((await app.api(endpoint, 'POST', {})).cached, true);
  assert.equal(called, 1);
});

test('source notes and portable files have distinct states, and an existing external destination is protected', async (t) => {
  const app = await fixture(t),
    a = await app.add('打包预设', 'template', { file: 'preset.txt', content: 'Original' });
  const foreign = join(app.work, 'foreign');
  await mkdir(foreign);
  await writeFile(join(foreign, 'original.txt'), 'Keep');
  const path = '/assets/' + a.id;
  await assert.rejects(app.api(path + '/install-plan', 'POST', { mode: 'directory', target: foreign }), {
    code: 'destination_exists',
  });
  const dir = join(app.work, 'new'),
    op = { mode: 'directory', target: dir },
    plan = await app.api(path + '/install-plan', 'POST', op);
  const result = await app.api(path + '/install-apply', 'POST', { ...op, ticket: plan.ticket });
  assert.equal(result.locations[0].valid, true);
  assert.equal(await readFile(join(dir, 'preset.txt'), 'utf8'), 'Original');
  assert.equal((await app.api(path + '/install-plan', 'POST', op)).action, 'use');
  const profile = app.harnesses.save({ name: '受限客户端' }, OWNER),
    identity = app.harnesses.issueKey(profile.id);
  await assert.rejects(app.api(path + '/placement', 'GET', undefined, identity), { status: 403 });
  const note = (
    await app.catalog.create({ name: '引擎资料', type: 'engine', file: '记录.md', content: '登记' }, OWNER, {
      source: { kind: 'feishu' },
    })
  ).assets[0];
  assert.equal((await app.api('/assets/' + note.id + '/placement')).source, 'record');
  await app.patch(a.id, { dependencies: [note.id] });
  assert.equal((await app.api(path + '/readiness')).ready, false);
  assert.equal(await readFile(join(foreign, 'original.txt'), 'utf8'), 'Keep');
});
