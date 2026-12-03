
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { ReadableStream } from 'node:stream/web';
import { zipSync } from 'fflate';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { MAX_DOWNLOAD_BYTES, digest, packZip, snapshotDigest } from '../server/files.mjs';
import { Operations } from '../server/progress.mjs';
import { cleanError } from '../server/errors.mjs';
import { GitHub, parseGitHub } from '../server/github.mjs';

test('an interrupted public ZIP transfer retries the direct GitHub path with a fresh staging file', async () => {
  const scratch = resolve('../02-产物/23-构建与归档', 'large-github-archive-test');
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'fallback-'));
  const archive = packZip([['repo/README.md', Buffer.from('direct fallback')]]);
  const requested = [];
  const git = new GitHub(async (url) => {
    requested.push(url.hostname);
    if (url.hostname === 'api.github.com') return new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(archive.slice(0, 12));
        await sleep(40);
        controller.error(new TypeError('terminated'));
      },
    }));
    return new Response(archive, { headers: { 'content-length': String(archive.byteLength) } });
  });
  const download = await git.download(parseGitHub('https://github.com/qa/repo'), 'a'.repeat(40), '', { directory });
  try {
    assert.deepEqual(requested, ['api.github.com', 'codeload.github.com']);
    assert.deepEqual(download.files.map(([path]) => path), ['README.md']);
  } finally {
    await download.dispose();
  }
  assert.deepEqual(await readdir(directory), []);
});

test('disk-backed repository archive exceeds the legacy transfer cap and exposes measurable ZIP bytes', async () => {
  const scratch = resolve('../02-产物/23-构建与归档', 'large-github-archive-test');
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'transfer-'));
  const contents = Buffer.alloc(MAX_DOWNLOAD_BYTES + 1024, 0x61);
  const archive = zipSync({ 'sample/archive.bin': contents }, { level: 0 });
  assert.ok(archive.byteLength > MAX_DOWNLOAD_BYTES);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let firstChunk;
  const started = new Promise((resolve) => { firstChunk = resolve; });
  const git = new GitHub(async () => {
    let step = 0;
    return new Response(new ReadableStream({
      async pull(controller) {
        if (step++ === 0) {
          controller.enqueue(archive.subarray(0, 1024));
          return;
        }
        firstChunk();
        await held;
        controller.enqueue(archive.subarray(1024));
        controller.close();
      },
    }), { headers: { 'content-length': String(archive.byteLength) } });
  });
  const operations = new Operations();
  const actor = { role: 'owner', id: 'fixture' };
  const pending = operations.run({ actor, label: 'Download' }, () =>
    git.download(parseGitHub('https://github.com/example/archive'), 'c'.repeat(40), '', { directory }));
  await started;
  let downloaded;
  try {
    for (let attempt = 0; attempt < 100 && operations.list(actor)[0]?.done !== 1024; attempt++) await sleep(5);
    const progress = operations.list(actor)[0];
    assert.equal(progress.done, 1024);
    assert.equal(progress.total, archive.byteLength);
    release();
    downloaded = await pending;
    assert.deepEqual(downloaded.files.map(([name, { size }]) => [name, size]), [['archive.bin', contents.byteLength]]);
    assert.equal(await snapshotDigest(downloaded.files[0][1]), digest(contents));
  } finally {
    release();
    const opened = downloaded ?? await pending.catch(() => null);
    await opened?.dispose();
  }
  assert.deepEqual(await readdir(directory), []);
});

const first = 'a'.repeat(40);
const next = 'b'.repeat(40);
const address = 'https://github.com/example/workspace';
const archive = (label) => packZip([
  ['workspace-zip/skills/review/SKILL.md', Buffer.from('---\nname: review\n---\n' + label)],
  ['workspace-zip/README.md', Buffer.from('# Repository notes')],
]);

test('repository archives use GitHub REST media type and recover from an upstream HTTP 415', async () => {
  let fallback = false;
  const source = parseGitHub(address + '/tree/main/skills/review');
  const git = new GitHub(async (url, options) => {
    if (url.pathname.startsWith('/repos/example/workspace/contents/')) {
      return Response.json([{ type: 'file', name: 'SKILL.md' }]);
    }
    if (url.pathname.includes('/zipball/')) {
      assert.equal(options.headers.Accept, 'application/vnd.github+json');
      if (fallback) return new Response(null, { status: 415 });
      return new Response(null, { status: 302, headers: { Location: 'https://codeload.github.com/example/workspace/zip/' + first } });
    }
    assert.equal(url.hostname, 'codeload.github.com');
    assert.equal(url.pathname.split('/').at(-1), first);
    assert.equal(options.headers.Accept, 'application/octet-stream');
    return new Response(archive('tracked commit'));
  });

  assert.deepEqual((await git.download(source, first)).files.map(([name]) => name), ['SKILL.md']);
  fallback = true;
  assert.deepEqual((await git.download(source, first)).files.map(([name]) => name), ['SKILL.md']);
});

test('explicit release downloads distinguish a pinned tag and a new copy of the same release asset', async () => {
  const source = parseGitHub(address + '/releases/download/v1.0.0/test.zip');
  const git = new GitHub(async (url) => {
    if (url.pathname.endsWith('/releases/latest')) {
      return Response.json({ tag_name: 'v2.0.0', assets: [{ name: 'test.zip' }] });
    }
    assert.equal(url.pathname, '/example/workspace/releases/download/v2.0.0/test.zip');
    return new Response(packZip([['README.md', Buffer.from('# Current release')]]));
  });
  assert.equal((await git.resolve(source)).version, 'v1.0.0');
  assert.equal((await git.resolve(source, '', { latest: true })).version, 'v2.0.0');
  assert.deepEqual((await git.download(source, 'v2.0.0')).files.map(([name]) => name), ['README.md']);
  const differentAsset = parseGitHub(address + '/releases/download/v1.0.0/platform-only.zip');
  await assert.rejects(git.resolve(differentAsset, '', { latest: true }), { code: 'missing_release_asset' });
});

test('GitHub errors identify network, HTTP, format and local disk failures without exposing exception content', async () => {
  const source = parseGitHub(address);
  for (const [networkCode, expected] of [
    ['ENOTFOUND', 'network_dns'], ['ETIMEDOUT', 'timeout'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'network_tls'], ['UND_ERR_SOCKET', 'network_interrupted'],
    ['ECONNREFUSED', 'network_unreachable'],
  ]) {
    const git = new GitHub(async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('private token=unsafe-value'), { code: networkCode }) });
    });
    await assert.rejects(git.resolve(source), (error) => {
      assert.equal(error.code, expected);
      assert.match(error.details.stage, /连接/);
      assert.equal(error.details.host, 'api.github.com');
      assert.ok(error.details.cause && error.details.hint);
      assert.doesNotMatch(JSON.stringify(error), /unsafe-value/);
      return true;
    });
  }
  const forbidden = new GitHub(async () => new Response('Forbidden', { status: 403 }));
  await assert.rejects(forbidden.resolve(source, 'fixture'), { code: 'github_access_denied' });
  const limited = new GitHub(async () => new Response(null, { status: 429, headers: { 'Retry-After': '12' } }));
  await assert.rejects(limited.request('https://api.github.com/repos/example/workspace'), (error) =>
    error.code === 'github_rate_limit' && error.details.status === 429 && error.details.retryAfterSeconds === 12);
  await assert.rejects(new GitHub(async () => new Response('<html>proxy</html>')).resolve(source), { code: 'github_format' });
  const disk = cleanError(Object.assign(new Error('private path'), { code: 'ENOSPC' }));
  assert.equal(disk.code, 'disk_full');
  assert.doesNotMatch(disk.message, /private/);
  assert.equal(disk.details.stage, '访问本机文件');
});

test('oversized Three.js archive offers the same-commit build URL and the build uses raw files', async () => {
  const repo = 'https://github.com/mrdoob/three.js';
  const packages = { 'three.module.js': "export * from './three.core.js';", 'three.core.js': 'export const REVISION = 187;' };
  let archiveCalls = 0;
  const rawRequests = [];
  const git = new GitHub(async (url) => {
    if (url.pathname.includes('/zipball/')) {
      archiveCalls += 1;
      return new Response('fixture', { headers: { 'Content-Length': String(MAX_DOWNLOAD_BYTES + 1) } });
    }
    if (url.hostname === 'api.github.com') {
      assert.equal(url.pathname, '/repos/mrdoob/three.js/contents/build');
      assert.equal(url.searchParams.get('ref'), first);
      return Response.json(Object.entries(packages).map(([name, script]) =>
        ({ type: 'file', name, path: 'build/' + name, size: Buffer.byteLength(script) })));
    }
    assert.equal(url.hostname, 'raw.githubusercontent.com');
    assert.ok(url.pathname.startsWith('/mrdoob/three.js/' + first + '/build/'));
    const file = url.pathname.split('/').at(-1);
    rawRequests.push(file);
    return new Response(packages[file]);
  });
  let recovery;
  await assert.rejects(git.download(parseGitHub(repo), first), (error) => {
    assert.equal(error.code, 'download_limit');
    assert.equal(error.details.limitBytes, MAX_DOWNLOAD_BYTES);
    assert.equal(error.details.expectedBytes, MAX_DOWNLOAD_BYTES + 1);
    assert.equal(error.details.receivedBytes, undefined);
    assert.equal(error.details.recoveryUrl, repo + '/tree/' + first + '/build');
    recovery = error.details.recoveryUrl;
    return true;
  });
  const selected = await git.download(parseGitHub(recovery), first);
  assert.deepEqual(selected.files.map(([key, value]) => [key, value.toString()]),
    [['three.core.js', packages['three.core.js']], ['three.module.js', packages['three.module.js']]]);
  assert.deepEqual(rawRequests, ['three.core.js', 'three.module.js']);
  assert.equal(archiveCalls, 1);
});

async function fixture(t, { background = false } = {}) {
  const base = resolve('../02-产物/23-构建与归档', 'test-runs');
  await mkdir(base, { recursive: true });
  const data = await mkdtemp(join(base, 'github-versions-'));
  let head = first;
  const downloads = [];
  const github = new GitHub(async (url) => {
    if (url.pathname === '/repos/example/workspace/commits') return Response.json([{ sha: head }]);
    const version = url.pathname.split('/').at(-1);
    if (url.pathname.includes('/zipball/') && [first, next].includes(version)) {
      downloads.push(version);
      return new Response(archive(version === first ? 'locked source' : 'latest source'));
    }
    return new Response(null, { status: 404 });
  });
  const app = await createApp({ data, publicRoot: resolve('../02-产物/23-构建与归档/build', 'public'), github, background, seed: false });
  t.after(() => app.close());
  const origin = await app.listen();
  async function request(path, method = 'GET', body) {
    const response = await fetch(origin + '/api' + path, {
      method, headers: { Authorization: 'Bearer ' + app.key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  }
  return { request, downloads, moveHead: () => { head = next; } };
}

test('latest download keeps the original lock and locked download can restore it', async (t) => {
  const app = await fixture(t);
  const imported = await app.request('/import/github', 'POST', { url: address, mode: 'reference' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const source = '/sources/' + imported.body.source.id;
  assert.equal(imported.body.source.lockedVersion, first);
  assert.equal(imported.body.source.pinned, true);

  app.moveHead();
  const newer = await app.request(source + '/latest', 'POST', {});
  assert.equal(newer.status, 200, JSON.stringify(newer.body));
  assert.equal(newer.body.source.version, next);
  assert.equal(newer.body.source.lockedVersion, first);
  assert.equal(newer.body.source.pinned, false);

  const older = await app.request(source + '/restore', 'POST');
  assert.equal(older.status, 200, JSON.stringify(older.body));
  assert.equal(older.body.source.version, first);
  assert.equal(older.body.source.pinned, true);
  assert.deepEqual(older.body.source.versions.map(({ version }) => version), [next, first]);
  assert.deepEqual(app.downloads, [next, first]);

  const unpinned = await app.request(source + '/pin', 'POST', { pinned: false });
  assert.equal(unpinned.body.pinned, false);
  assert.equal(unpinned.body.lockedVersion, '');
  const batch = await app.request('/updates', 'POST', { action: 'apply' });
  assert.equal(batch.body[0].source.version, next);
});

test('the real timer reports checks and keeps the chosen version of a pinned source', async (t) => {
  const app = await fixture(t, { background: true });
  const source = await app.request('/import/github', 'POST', { url: address, mode: 'reference', autoUpdate: true });
  assert.equal(source.status, 200);
  assert.equal((await app.request('/sources/' + source.body.source.id + '/restore', 'POST')).status, 200);
  app.moveHead();
  const enabled = await app.request('/settings', 'PATCH', { updateMode: 'apply', updateScope: 'all', updateInterval: 5 });
  assert.equal(enabled.status, 200);
  const initial = (await app.request('/updates')).body;
  assert.equal(initial.scheduled, true);
  const deadline = Date.now() + 17_000;
  let finished;
  while (Date.now() < deadline) {
    const status = (await app.request('/updates')).body;
    if (status.finishedAt) {
      finished = status;
      break;
    }
    await sleep(125);
  }

  assert.ok(finished, 'the local GitHub scheduler did not finish');
  assert.equal(finished.checked, 1);
  assert.equal(finished.available, 1);
  assert.equal(finished.updated, 0);
  assert.equal(finished.failed, 0);
  assert.ok(Date.parse(finished.nextAt) > Date.now());
  const sources = (await app.request('/sources')).body;
  assert.equal(sources[0].version, first);
  assert.equal(sources[0].pendingVersion, next);
  assert.deepEqual(app.downloads, [first]);
});
