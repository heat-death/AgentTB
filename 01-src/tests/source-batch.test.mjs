import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { AppError } from '../server/errors.mjs';
import { digest } from '../server/files.mjs';
import { OWNER } from '../server/seed.mjs';

const firstVersion = 'a'.repeat(40);
const latestVersion = 'b'.repeat(40);

test('selected batch actions honor exact scope, eligibility, and measured outcomes', { timeout: 10000 }, async (t) => {
  const container = resolve('../02-产物/23-构建与归档/test-runs');
  await mkdir(container, { recursive: true });
  const data = await mkdtemp(join(container, 'source-batch-'));
  const downloads = [];
  const resolved = [];
  const fetching = Promise.withResolvers();
  const continueDownload = Promise.withResolvers();
  let upstream = firstVersion;
  const github = {
    async resolve(source) {
      resolved.push(source.repo);
      return { version: upstream };
    },
    async download(source, version) {
      downloads.push([source.repo, version]);
      if (source.repo === 'selected') {
        fetching.resolve();
        await continueDownload.promise;
      }
      if (source.repo === 'broken') throw new AppError('测试服务暂不可用', 502, 'github_service');
      const bytes = Buffer.from('---\nname: ' + source.repo + '\n---\n# ' + version);
      return { files: [['SKILL.md', bytes]], checksum: digest(bytes) };
    },
  };
  const app = await createApp({ data, publicRoot: resolve('../02-产物/23-构建与归档/build/public'), seed: false, background: false, github });
  const origin = await app.listen();
  t.after(async () => { continueDownload.resolve(); await app.close(); });

  const headers = { Authorization: 'Bearer ' + app.key, 'Content-Type': 'application/json' };
  const post = (path, body, extra = {}) => fetch(origin + '/api' + path, {
    method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });
  async function importRef(repo) {
    const response = await post('/import/github', { url: 'https://github.com/example/' + repo, mode: 'reference' });
    assert.equal(response.status, 200);
    return response.json();
  }
  const selected = (await importRef('selected')).source;
  const unselected = (await importRef('unselected')).source;
  const broken = (await importRef('broken')).source;
  const archived = await importRef('archived');
  app.catalog.update(archived.assets[0].id, { revision: archived.assets[0].revision, archived: true }, OWNER);

  const operation = randomUUID();
  const running = post('/updates', { action: 'download', ids: [archived.source.id, selected.id, selected.id, broken.id] },
    { 'X-AgentTB-Operation': operation });
  await fetching.promise;
  try {
    const progress = await fetch(origin + '/api/progress', { headers }).then((reply) => reply.json());
    assert.deepEqual(progress.find(({ id }) => id === operation).overall, { done: 1, total: 3, unit: 'items' });
  } finally {
    continueDownload.resolve();
  }

  const reply = await running;
  assert.equal(reply.status, 200);
  const rows = await reply.json();
  assert.deepEqual(rows.map(({ id, status }) => [id, status]),
    [[archived.source.id, 'skipped'], [selected.id, 'downloaded'], [broken.id, 'failed']]);
  assert.match(rows[0].reason, /归档/);
  assert.equal(rows[2].code, 'github_service');
  assert.deepEqual(downloads, [['selected', firstVersion], ['broken', firstVersion]]);
  assert.equal(app.store.get('package', unselected.id).snapshot, '');

  upstream = latestVersion;
  resolved.length = 0;
  const check = await post('/updates', { action: 'check', ids: [unselected.id] }).then((response) => response.json());
  assert.deepEqual(resolved, ['unselected']);
  assert.equal(check[0].status, 'available');
  assert.equal(check[0].source.pendingVersion, latestVersion);

  const applied = await post('/updates', { action: 'apply', ids: [selected.id, unselected.id] }).then((response) => response.json());
  assert.deepEqual(applied.map(({ id, status }) => [id, status]), [[selected.id, 'skipped'], [unselected.id, 'skipped']]);
  assert.match(applied[0].reason, /锁定/);
  assert.match(applied[1].reason, /先下载/);
  const all = await post('/updates', { action: 'check' }).then((response) => response.json());
  assert.deepEqual(new Set(all.map(({ id }) => id)), new Set([selected.id, unselected.id, broken.id]));
  assert.equal((await post('/updates', { action: 'download' })).status, 400);
  assert.equal((await post('/updates', { action: 'check', ids: [] })).status, 400);
});
