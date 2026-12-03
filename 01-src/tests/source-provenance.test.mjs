import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { Catalog } from '../server/catalog.mjs';
import { AppError } from '../server/errors.mjs';
import { OWNER } from '../server/seed.mjs';
import { Store } from '../server/store.mjs';

const root = resolve('../02-产物/23-构建与归档', 'test-runs');
const address = 'https://github.com/demo/acquisition';
const version = 'a'.repeat(40);
const github = {
  resolve: async () => ({ version }),
  download: async () => ({ checksum: '', files: [['index.mjs', Buffer.from('export {};')]] }),
};
const lead = { key: 'record', host: 'feishu', hostName: '飞书 · Agent Workflow', mode: 'record', scope: '项目清单',
  installed: false, components: [] };

async function fixture(t, remote = github) {
  await mkdir(root, { recursive: true });
  const store = new Store(await mkdtemp(join(root, 'source-provenance-')));
  t.after(() => store.close());
  return { store, catalog: new Catalog(store, remote) };
}

async function save(catalog, source, origins, file = 'index.mjs') {
  const pkg = catalog.createPackage('Acquisition fixture', source, 'copy', { type: 'script' });
  const { assets: [asset] } = await catalog.savePackage(pkg, [[file, Buffer.from('# Fixture')]],
    [{ type: 'script', file, origins }], OWNER);
  return { asset, pkg };
}

test('actual software copies and verified GitHub references are separate from discovery leads and associated repositories', async (t) => {
  const { catalog } = await fixture(t);
  const installed = await save(catalog, { kind: 'harness', path: 'private-local-path' }, [
    { key: 'first', host: 'codex', hostName: 'Codex', mode: 'files' },
    { key: 'duplicate', host: 'codex', hostName: 'Codex', mode: 'files' },
    { key: 'other', host: 'devin', hostName: 'Devin', mode: 'metadata' },
    lead,
  ]);
  const associated = await catalog.setPackageUpstream(installed.pkg.id, { url: address }, OWNER);
  assert.equal(associated.githubLinked, true);
  const current = catalog.assetView(catalog.asset(installed.asset.id, OWNER));
  assert.equal(current.installationPath, join(catalog.objectPath(installed.pkg.snapshot), 'index.mjs'));
  const client = { role: 'agent', id: 'client-fixture', name: 'Client' };
  assert.equal(catalog.assetView(catalog.asset(installed.asset.id, client), undefined, client).installationPath, undefined);
  assert.deepEqual(current.source.acquisition, {
    kind: 'harness', status: 'acquired', hosts: [{ id: 'codex', name: 'Codex' }, { id: 'devin', name: 'Devin' }],
  });
  assert.deepEqual(catalog.listSources()[0].acquisition, current.source.acquisition);
  assert.ok(current.origins.some((origin) => origin.host === 'feishu'));

  const ref = await catalog.importGitHub({ url: address, type: 'script', mode: 'reference' }, OWNER);
  assert.deepEqual(ref.source.acquisition, { kind: 'github', status: 'reference', url: address });
  assert.equal(ref.assets[0].installationPath, undefined);
  const fetched = await catalog.applyPackage(ref.source.id, OWNER, { restore: true });
  assert.deepEqual(fetched.source.acquisition, { kind: 'github', status: 'acquired', url: address });
});

test('adoption, rollback and portable migration classify the source of the currently selected files', async (t) => {
  const { catalog, store } = await fixture(t);
  const original = await save(catalog, { kind: 'feishu', url: address }, [lead], '工具记录.md');
  const originalSnapshot = original.pkg.snapshot;
  assert.deepEqual(original.asset.source.acquisition, { kind: 'unknown', status: 'unknown' });
  await catalog.checkPackage(original.pkg.id, OWNER);
  const adopted = await catalog.applyPackage(original.pkg.id, OWNER, { adoptVersion: version });
  assert.deepEqual(adopted.source.acquisition, { kind: 'github', status: 'acquired', url: address });
  const adoptedSnapshot = store.require('package', original.pkg.id).snapshot;
  assert.equal(catalog.rollback(original.pkg.id, originalSnapshot, OWNER).acquisition.kind, 'unknown');
  assert.equal(catalog.rollback(original.pkg.id, adoptedSnapshot, OWNER).acquisition.kind, 'github');
  await catalog.setPackageUpstream(original.pkg.id, { url: '' }, OWNER);
  const persisted = catalog.assetView(catalog.asset(original.asset.id, OWNER));
  assert.deepEqual(persisted.source.acquisition, { kind: 'github', status: 'acquired', url: address });
  const native = await save(catalog, { kind: 'harness' }, [
    { key: 'native', host: 'codex', hostName: 'Codex', mode: 'files', path: 'private-local-path' },
  ]);

  const exported = await exportLibrary(store, catalog, 'all', OWNER);
  const receiver = await fixture(t);
  await importLibrary(receiver.store, receiver.catalog, exported, OWNER);
  const copied = receiver.catalog.assetView(receiver.catalog.asset(original.asset.id, OWNER));
  assert.deepEqual(copied.source.acquisition, persisted.source.acquisition);
  assert.equal(copied.origins[0].host, 'feishu');
  assert.equal(copied.origins[0].mode, 'record');
  const other = receiver.catalog.assetView(receiver.catalog.asset(native.asset.id, OWNER));
  assert.deepEqual(other.source.acquisition.hosts, [{ id: 'codex', name: 'Codex' }]);
});

test('failed downloads keep safe diagnostic details on the existing package', async (t) => {
  const problem = new AppError('下载内容过大', 413, 'download_limit', {
    stage: '下载压缩包', hint: '选择子目录', limitBytes: 1024, credential: 'never persist',
  });
  const { catalog } = await fixture(t, { ...github, download: async () => { throw problem; } });
  const ref = await catalog.importGitHub({ url: address, type: 'script', mode: 'reference' }, OWNER);
  await assert.rejects(catalog.applyPackage(ref.source.id, OWNER, { restore: true }), (error) => error === problem);
  const source = catalog.listSources()[0];
  assert.equal(source.lastError, '下载内容过大');
  assert.deepEqual(source.lastErrorDetails, {
    code: 'download_limit', stage: '下载压缩包', hint: '选择子目录', limitBytes: 1024,
  });
  assert.equal(source.acquisition.status, 'reference');
});
