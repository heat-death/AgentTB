import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { AssetRemovals } from '../server/asset-removal.mjs';
import { AppError } from '../server/errors.mjs';
import { OWNER } from '../server/seed.mjs';

const output = resolve('../02-产物/23-构建与归档', 'test-runs');
const publicRoot = resolve('../02-产物/23-构建与归档/build/public');
const skill = '---\nname: removal-skill\ndescription: demo\n---\n# fixture';
const updatedSkill = skill + '\nEdited.';
const present = async (path) => access(path).then(() => true, () => false);

async function fixture(t) {
  await mkdir(output, { recursive: true });
  const base = await realpath(await mkdtemp(join(output, 'asset-removal-')));
  const home = join(base, 'home');
  await mkdir(home);
  const origin = join(base, 'original.md');
  await writeFile(origin, skill);
  const options = { data: join(base, 'Library'), publicRoot, seed: false, background: false, native: { home },
    locations: { node: process.execPath, bridge: resolve('../02-产物/23-构建与归档/build', 'mcp.mjs') } };
  const app = await createApp(options);
  const url = await app.listen();
  t.after(() => app.close());
  async function request(path, method = 'GET', payload, identity) {
    const response = await fetch(url + '/api' + path, { method,
      headers: {
        Authorization: 'Bearer ' + (identity?.key ?? app.key),
        ...(identity && { 'X-AgentTB-Client': identity.clientId }),
        ...(payload && { 'Content-Type': 'application/json' }),
      }, body: payload ? JSON.stringify(payload) : undefined });
    return { status: response.status, body: await response.json() };
  }
  return { ...app, options, base, origin, request };
}

test('file removal moves all managed bytes, stops consumers, and restores them without changing the stable asset ID', async (t) => {
  const { catalog, request, store, origin } = await fixture(t);
  const imported = await catalog.importLocal({ path: origin, type: 'skill' }, OWNER);
  const { id, revision } = imported.assets[0];
  const url = '/assets/' + id;
  const edited = await request(url + '/text', 'PUT', { content: updatedSkill, revision });
  assert.equal(edited.status, 200);
  const pkg = catalog.packageFor(catalog.asset(id));
  catalog.setPackageAuto(pkg.id, true);
  const snapshot = catalog.objectPath(pkg.snapshot);
  const overlay = join(store.root, 'edits', Object.values(catalog.asset(id).overlays)[0].id + '.txt');
  const flow = await request('/flows', 'POST', {
    name: 'Dependent workflow', kind: 'tools', nodes: [{ id: 'read', type: 'asset', config: { assetId: id } }], edges: [],
  });
  assert.equal(flow.status, 200);
  const share = await request(url + '/codex-share', 'POST', {});
  assert.equal(share.body.status, 'shared', JSON.stringify(share.body));
  const nativeFile = join(share.body.destination, 'SKILL.md');
  assert.equal(await readFile(nativeFile, 'utf8'), updatedSkill);
  const harness = await request('/harnesses', 'POST', { name: 'Isolated harness' });
  const synced = await request('/harnesses/' + harness.body.id + '/sync', 'POST', {});
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.results[0].action, 'add');
  const syncedPath = join(synced.body.destination, synced.body.results[0].name);
  assert.equal(await readFile(join(syncedPath, 'SKILL.md'), 'utf8'), updatedSkill);

  const plan = await request(url + '/removal');
  assert.equal(plan.body.files.allowed, true);
  assert.deepEqual(plan.body.managedTargets, ['Isolated harness']);
  assert.deepEqual(plan.body.workflows, [{ id: flow.body.id, name: flow.body.name }]);
  const removed = await request(url + '/removal', 'POST', { mode: 'files', revision: plan.body.revision });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.archived, false);
  assert.equal(removed.body.available, false);
  assert.equal(removed.body.filesMoved, 2);
  assert.equal(removed.body.source.filesRemoved, true);
  assert.equal(removed.body.source.autoUpdate, true);
  assert.equal(await present(snapshot), false);
  assert.equal(await present(overlay), false);
  assert.equal(await present(nativeFile), false);
  assert.equal(await present(syncedPath), false);
  assert.equal(await readFile(origin, 'utf8'), skill);
  assert.equal((await request('/assets?filesRemoved=true')).body[0].id, id);
  const validations = await request('/flows/validate', 'POST', flow.body);
  assert.ok(validations.body.warnings.some(({ message }) => /工具文件在回收区/.test(message)));

  const restored = await request(url + '/restore-files', 'POST', { revision: removed.body.revision });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.id, id);
  assert.equal(restored.body.available, true);
  assert.equal(restored.body.archived, false);
  assert.equal(await readFile(nativeFile, 'utf8'), updatedSkill);
  assert.equal(await present(snapshot), true);
  assert.equal(await present(overlay), true);
  assert.deepEqual((await request('/assets?filesRemoved=true')).body, []);
  const republished = await request('/harnesses/' + harness.body.id + '/sync', 'POST', {});
  assert.equal(republished.body.results[0].action, 'update');
  assert.equal(await readFile(join(syncedPath, 'SKILL.md'), 'utf8'), updatedSkill);
});

test('association-only and both leave originals safe and restore the file and association independently', async (t) => {
  const { catalog, request, origin } = await fixture(t);
  const asset = (await catalog.importLocal({ path: origin, type: 'skill' }, OWNER)).assets[0];
  const url = '/assets/' + asset.id;
  const snapshot = catalog.objectPath(catalog.packageFor(catalog.asset(asset.id)).snapshot);
  const credentials = await request('/harnesses/author', 'POST', { name: 'Read only verification' });
  assert.equal(credentials.status, 200);
  assert.equal((await request(url + '/removal', 'GET', undefined, credentials.body)).status, 403);
  const association = await request(url + '/removal', 'POST', { revision: asset.revision, mode: 'association' });
  assert.equal(association.status, 200, JSON.stringify(association.body));
  assert.equal(association.body.archived, true);
  assert.equal(association.body.available, true);
  assert.equal(await present(snapshot), true);
  assert.deepEqual((await request('/assets')).body, []);
  assert.deepEqual((await request('/sources')).body, []);
  assert.equal((await request(url + '/download', 'POST', {})).body.code, 'asset_archived');
  const restored = await request(url, 'PATCH', { revision: association.body.revision, archived: false });
  assert.equal(restored.body.archived, false);
  assert.equal((await request('/sources')).body[0].id, asset.packageId);
  const both = await request(url + '/removal', 'POST', { revision: restored.body.revision, mode: 'both' });
  assert.equal(both.status, 200, JSON.stringify(both.body));
  assert.equal(both.body.archived, true);
  assert.equal(both.body.available, false);
  assert.equal((await request('/assets?filesRemoved=true')).body[0].id, asset.id);
  const files = await request(url + '/restore-files', 'POST', { revision: both.body.revision });
  assert.equal(files.body.archived, true);
  assert.equal(files.body.available, true);
  const all = await request(url, 'PATCH', { revision: files.body.revision, archived: false });
  assert.equal(all.body.archived, false);
  assert.equal(all.body.available, true);
  assert.equal(await readFile(origin, 'utf8'), skill);
});

test('shared package or linked original cannot lose files and rollback handles move failure', async (t) => {
  const { catalog, request, store, origin } = await fixture(t);
  const linked = (await catalog.importLocal({ path: origin, type: 'skill', mode: 'link' }, OWNER)).assets[0];
  const plan = await request('/assets/' + linked.id + '/removal');
  assert.equal(plan.body.files.allowed, false);
  const refused = await request('/assets/' + linked.id + '/removal', 'POST', { revision: linked.revision, mode: 'both' });
  assert.equal(refused.status, 409);
  assert.equal(await readFile(origin, 'utf8'), skill);

  const packageDoc = catalog.createPackage('Shared set', { kind: 'custom' }, 'copy', {});
  const shared = await catalog.savePackage(packageDoc, [['a.md', Buffer.from('A')], ['b.md', Buffer.from('B')]], [
    { name: 'A', type: 'rule', file: 'a.md' }, { name: 'B', type: 'rule', file: 'b.md' },
  ], OWNER);
  const [first, second] = shared.assets;
  const sharedPlan = await request('/assets/' + first.id + '/removal');
  assert.equal(sharedPlan.body.files.allowed, false);
  assert.deepEqual(sharedPlan.body.sharedWith, [{ id: second.id, name: second.name }]);
  assert.equal((await request('/assets/' + first.id + '/removal', 'POST', { revision: first.revision, mode: 'association' })).status, 200);
  assert.equal((await request('/assets/' + second.id)).body.available, true);
  assert.equal((await request('/sources')).body.some((source) => source.id === packageDoc.id), true);

  const { id, revision, packageId } = (await catalog.create({ name: 'Transactional fixture', type: 'rule', content: 'Record' }, OWNER)).assets[0];
  const snapshot = catalog.objectPath(store.get('package', packageId).snapshot);
  const transaction = store.tx.bind(store);
  store.tx = (work) => transaction(() => {
    work();
    throw new AppError('Injected storage transaction failure', 409, 'storage_conflict');
  });
  try {
    const failed = await request('/assets/' + id + '/removal', 'POST', { revision, mode: 'both' });
    assert.equal(failed.body.code, 'storage_conflict');
  } finally {
    store.tx = transaction;
  }
  assert.equal(await present(snapshot), true);
  assert.equal((await request('/assets/' + id)).body.archived, false);
  assert.equal((await request('/assets/' + id)).body.available, true);
});

test('an interrupted file move is restored from the journal, and built-in approval survives recoverable removal', async (t) => {
  const { catalog, store, request } = await fixture(t);
  const { id, revision, packageId } = (await catalog.create({ name: 'Builtin fixture', type: 'script', content: 'Help' }, OWNER,
    { runner: { kind: 'builtin', name: 'normalize' }, trusted: true })).assets[0];
  const root = await realpath(store.root);
  const from = catalog.objectPath(store.get('package', packageId).snapshot);
  const recovery = join(root, 'recycle', 'interrupted');
  await mkdir(recovery, { recursive: true });
  const to = join(recovery, 'snapshot');
  store.put('assetRemovalJournal', 'interrupted', {
    id: 'interrupted', state: 'pending', moves: [{ root, from, to, type: 'directory' }],
  });
  await rename(from, to);
  assert.equal(await present(from), false);
  new AssetRemovals(store, catalog).recoverInterrupted();
  assert.equal(await present(from), true);
  assert.equal(await present(to), false);
  assert.equal(store.get('assetRemovalJournal', 'interrupted').state, 'reverted');
  const url = '/assets/' + id;
  const removed = await request(url + '/removal', 'POST', { mode: 'files', revision });
  assert.equal(removed.status, 200);
  assert.equal((await request(url + '/run', 'POST', {})).body.code, 'files_removed');
  const restored = await request(url + '/restore-files', 'POST', { revision: removed.body.revision });
  assert.equal(restored.body.execution.authorized, true);
  assert.equal((await request(url + '/run', 'POST', { args: { value: ' demo ' } })).body.result, 'demo');
});
