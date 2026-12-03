import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { parseGitHub } from '../server/github.mjs';
import { OWNER } from '../server/seed.mjs';

const buildRoot = resolve('../02-产物/23-构建与归档');
const testRoot = join(buildRoot, 'test-runs');
const skill = '---\nname: relation-fixture\ndescription: demo\n---\n# fixture';

test('tool relations distinguish actual delivery from shared upstream and reflect live references', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const base = await realpath(await mkdtemp(join(testRoot, 'asset-relations-')));
  const home = join(base, 'home');
  await mkdir(home);
  const app = await createApp({
    data: join(base, 'Library'), publicRoot: join(buildRoot, 'build', 'public'),
    native: { home }, seed: false, background: false,
    locations: { node: process.execPath, bridge: join(buildRoot, 'build', 'mcp.mjs') },
  });
  const url = await app.listen();
  t.after(() => app.close());

  async function request(path, method = 'GET', body, identity) {
    const response = await fetch(url + '/api' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + (identity?.key ?? app.key),
        ...(identity && { 'X-AgentTB-Client': identity.clientId }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  }

  async function success(...args) {
    const response = await request(...args);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  }

  const { catalog } = app;
  const packageDoc = catalog.createPackage('Mixed delivery', parseGitHub('https://github.com/example/mixed'), 'copy');
  const imported = await catalog.savePackage(packageDoc, [
    ['SKILL.md', Buffer.from(skill)], ['config.md', Buffer.from('tool configuration')], ['README.md', Buffer.from('supporting file')],
  ], [
    { name: 'Fixture skill', type: 'skill', file: 'SKILL.md' },
    { name: 'Fixture configuration', type: 'rule', file: 'config.md' },
    { name: 'Earlier member', type: 'hook', file: 'old-hook.json' },
  ], OWNER);
  const [asset, sibling, missing] = imported.assets;
  const upstreamDoc = catalog.createPackage('Separate delivery', parseGitHub('https://github.com/example/mixed/tree/main/another'), 'reference');
  upstreamDoc.version = 'recorded-upstream';
  const sameOrigin = (await catalog.savePackage(upstreamDoc, [], [{ name: 'Separate tool', type: 'mcp' }], OWNER)).assets[0];
  const baseAsset = '/assets/' + asset.id;

  await success(baseAsset, 'PATCH', {
    revision: asset.revision, dependencies: [sibling.id, 'not_present'],
    runner: { kind: 'cli', engine: 'asset:' + sibling.id },
  });
  await success('/assets/' + sameOrigin.id, 'PATCH', {
    revision: sameOrigin.revision, runner: { kind: 'http', method: 'GET', url: 'https://example.invalid', connectionId: asset.id },
  });

  const flow = await success('/flows', 'POST', {
    name: 'Consumer', kind: 'tools', nodes: [{ id: 'read', title: 'Read skill', type: 'asset', config: { assetId: asset.id } }], edges: [],
  });
  await success('/flows', 'POST', {
    name: 'Unrelated trigger', kind: 'workflow', nodes: [{ id: 'trigger', type: 'automation',
      config: { mode: 'trigger', assetId: asset.id } }], edges: [],
  });
  const profile = await success('/profiles', 'POST', { name: 'Usage role', toolIds: [asset.id] });

  const shared = await success(baseAsset + '/codex-share', 'POST', {});
  assert.equal(shared.status, 'shared', JSON.stringify(shared));
  const host = await success('/harnesses', 'POST', { name: 'Isolated harness' });
  await success('/harnesses/' + host.id + '/sync', 'POST', {});
  const relations = await success(baseAsset + '/relations');
  assert.equal(relations.package.id, imported.source.id);
  assert.equal(relations.package.version, imported.source.version);
  assert.equal(relations.package.state, 'snapshot');
  assert.deepEqual(new Set(relations.package.members.map(({ id }) => id)), new Set([asset.id, sibling.id, missing.id]));
  assert.deepEqual(relations.package.members.find((tool) => tool.id === missing.id),
    { id: missing.id, name: missing.name, type: missing.type, archived: false, available: false, missing: true });
  assert.ok(!relations.package.members.some(({ id }) => id === sameOrigin.id));
  assert.deepEqual(relations.dependencies.map(({ id, kinds }) => ({ id, kinds })), [
    { id: sibling.id, kinds: ['dependency', 'engine'] }, { id: 'not_present', kinds: ['dependency'] },
  ]);
  assert.equal(relations.dependencies[1].missing, true);
  assert.deepEqual(relations.dependents.map(({ id, kinds }) => ({ id, kinds })),
    [{ id: sameOrigin.id, kinds: ['connection'] }]);
  assert.deepEqual(relations.workflows, [{
    id: flow.id, name: flow.name, kind: 'tools', enabled: true, nodes: [{ id: 'read', title: 'Read skill', type: 'asset' }],
  }]);
  assert.deepEqual(relations.profiles, [{ id: profile.id, name: profile.name, roles: ['tool'] }]);
  assert.deepEqual(relations.bindings, [
    { id: host.id, name: host.name, kind: 'sync', status: 'recorded' },
    { id: 'codex', name: 'Codex', kind: 'share', status: 'shared' },
  ]);

  const remote = await success('/assets/' + sameOrigin.id + '/relations');
  assert.equal(remote.package.state, 'reference');
  assert.equal(remote.package.version, null);
  const identity = await success('/harnesses/author', 'POST', { name: 'Authenticated workflow agent' });
  assert.equal((await request(baseAsset, 'GET', undefined, identity)).status, 200);
  assert.equal((await request(baseAsset + '/relations', 'GET', undefined, identity)).status, 403);

  await success('/profiles/' + profile.id, 'PATCH', { revision: profile.revision, archived: true });
  await success('/flows/' + flow.id + '/permissions', 'PATCH', { revision: flow.revision, archived: true });
  const afterArchive = await success(baseAsset + '/relations');
  assert.deepEqual(afterArchive.profiles, []);
  assert.deepEqual(afterArchive.workflows, []);
});