import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { GitHub, parseGitHub } from '../server/github.mjs';

const locked = 'a'.repeat(40);
const latest = 'b'.repeat(40);
const ordinary = (path, size) => ({ path, size, type: 'blob', mode: '100644' });

test('package preflight resolves both versions, reports source and transfer separately, and leaves the library untouched', async (t) => {
  const scratch = resolve('../02-产物/23-构建与归档/test-runs');
  await mkdir(scratch, { recursive: true });
  const data = await mkdtemp(join(scratch, 'package-info-'));
  const requests = [];
  const github = new GitHub(async (url, options) => {
    const method = options.method || 'GET';
    requests.push({ host: url.hostname, path: url.pathname, method });
    if (url.pathname.endsWith('/commits')) return Response.json([{ sha: latest }]);
    if (url.pathname.endsWith('/demo') && url.hostname === 'api.github.com') {
      return Response.json({ description: 'Verified project description', language: 'JavaScript' });
    }
    if (url.pathname.includes('/git/trees/')) {
      const pinned = url.pathname.endsWith(locked);
      return Response.json({ truncated: false, tree: [
        ordinary('README.md', 20), ordinary('src/app.js', pinned ? 200 : 320),
        { path: 'shortcut', size: 8, mode: '120000', type: 'blob' },
      ] });
    }
    if (url.pathname.includes('/zipball/')) {
      assert.equal(method, 'HEAD');
      return new Response(null, { status: 302, headers: {
        location: 'https://codeload.github.com/acme/demo/zip/' + url.pathname.split('/').at(-1),
      } });
    }
    assert.equal(url.hostname, 'codeload.github.com');
    assert.equal(method, 'HEAD');
    return new Response(null, { headers: {
      'Content-Type': 'application/zip',
      ...(url.pathname.endsWith(locked) && { 'Content-Length': '110' }),
    } });
  });
  const app = await createApp({ data, github, seed: false, background: false, publicRoot: resolve('../02-产物/23-构建与归档/build/public') });
  t.after(() => app.close());
  const url = await app.listen();
  const pkg = app.catalog.createPackage('Demo', parseGitHub('https://github.com/acme/demo'), 'reference');
  pkg.version = locked;
  pkg.lockedVersion = locked;
  app.store.put('package', pkg.id, pkg);
  const filesBefore = await readdir(data);
  const path = url + '/api/sources/' + pkg.id + '/package-info';
  const headers = { Authorization: 'Bearer ' + app.key };
  const unauthorized = await fetch(path);
  assert.equal(unauthorized.status, 401);
  assert.equal(requests.length, 0);
  const received = await fetch(path + '?version=latest', { headers });
  assert.equal(received.status, 200);
  const first = await received.json();
  assert.equal(first.version, latest);
  assert.equal(first.requested, 'latest');
  assert.equal(first.currentVersion, null);
  assert.equal(first.lockedVersion, locked);
  assert.equal(first.logicalBytes, 340);
  assert.equal(first.transferBytes, null);
  assert.equal(first.fileCount, 2);
  assert.equal(first.sizeStatus, 'known');
  assert.equal(first.description, 'Verified project description');
  assert.equal(first.language, 'JavaScript');
  const pinned = await (await fetch(path + '?version=locked', { headers })).json();
  assert.equal(pinned.version, locked);
  assert.equal(pinned.requested, 'locked');
  assert.equal(pinned.logicalBytes, 220);
  assert.equal(pinned.transferBytes, 110);
  assert.equal((await fetch(path + '?version=arbitrary', { headers })).status, 400);
  assert.deepEqual(app.store.get('package', pkg.id), pkg);
  assert.deepEqual(await readdir(data), filesBefore);
});

test('only complete metadata yields a scoped logical file total, and only the observed raw file header yields a transfer total', async () => {
  const github = new GitHub(async (url, options) => {
    if (url.hostname === 'raw.githubusercontent.com') {
      assert.equal(options.method, 'HEAD');
      return new Response(null, { headers: { 'Content-Length': '10' } });
    }
    if (url.pathname.endsWith('/demo')) return new Response(null, { status: 404 });
    assert.match(url.pathname, /\/git\/trees\//);
    return Response.json({ truncated: !url.pathname.endsWith(locked), tree: [
      { path: 'tools', mode: '040000', type: 'tree' },
      ordinary('tools/first.js', 10), ordinary('tools/nested/second.js', 15), ordinary('tools-extra/ignored.js', 40),
    ] });
  });
  const directory = parseGitHub('https://github.com/acme/demo/tree/main/tools');
  const file = parseGitHub('https://github.com/acme/demo/blob/main/tools/first.js');
  const dirResult = await github.packageInfo(directory, locked);
  assert.equal(dirResult.kind, 'directory');
  assert.equal(dirResult.scope, 'tools');
  assert.equal(dirResult.logicalBytes, 25);
  assert.equal(dirResult.transferBytes, null);
  assert.equal(dirResult.fileCount, 2);
  const fileResult = await github.packageInfo(file, locked);
  assert.equal(fileResult.kind, 'file');
  assert.equal(fileResult.logicalBytes, 10);
  assert.equal(fileResult.transferBytes, 10);
  assert.equal(fileResult.fileCount, 1);
  const partial = await github.packageInfo(directory, latest);
  assert.equal(partial.sizeStatus, 'partial');
  assert.equal(partial.logicalBytes, null);
  assert.equal(partial.fileCount, null);
  await assert.rejects(github.packageInfo(parseGitHub('https://github.com/acme/demo/tree/main/missing'), locked),
    { code: 'missing_upstream_path' });
});

test('preflight reports a published release asset size without requesting the download', async () => {
  const requested = [];
  const github = new GitHub(async (url) => {
    requested.push(url.pathname);
    if (url.pathname.endsWith('/demo')) return Response.json({ description: 'Demo' });
    assert.match(url.pathname, /\/releases\/tags\/v2$/);
    return Response.json({ published_at: '2026-01-06T12:00:00Z', assets: [
      { name: 'sample.zip', size: 57203 }, { name: 'mac.zip', size: 61000 },
    ] });
  });
  const result = await github.packageInfo(parseGitHub('https://github.com/acme/demo/releases/download/v1/sample.zip'), 'v2');
  assert.equal(result.kind, 'release');
  assert.equal(result.scope, 'sample.zip');
  assert.equal(result.logicalBytes, null);
  assert.equal(result.transferBytes, 57203);
  assert.equal(result.publishedAt, '2026-01-06T12:00:00Z');
  assert.deepEqual(requested.toSorted(), ['/repos/acme/demo', '/repos/acme/demo/releases/tags/v2']);
});
