import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { packZip } from '../server/files.mjs';
import { GitHub } from '../server/github.mjs';

test('a GitHub import reports received bytes through the normal API without exposing jobs to another client', { timeout: 10_000 }, async (t) => {
  const container = resolve('../02-产物/23-构建与归档', 'test-runs');
  await mkdir(container, { recursive: true });
  const data = await mkdtemp(join(container, 'operation-qa-'));
  const content = Buffer.from('# Test import');
  const archive = packZip([['repo-sha/README.md', content]]);
  const first = Math.floor(archive.length / 2);
  const resume = Promise.withResolvers();
  const chunkSent = Promise.withResolvers();
  const github = new GitHub(async (url) => {
    if (url.pathname.endsWith('/commits')) return Response.json([{ sha: 'a'.repeat(40) }]);
    assert.match(url.pathname, /\/zipball\//);
    const body = new ReadableStream({
      async start(controller) {
        controller.enqueue(archive.subarray(0, first));
        chunkSent.resolve();
        await resume.promise;
        controller.enqueue(archive.subarray(first));
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-length': String(archive.length) } });
  });
  const app = await createApp({ data, publicRoot: resolve('../02-产物/23-构建与归档/build/public'), seed: false, background: false, github });
  const origin = await app.listen();
  t.after(async () => { resume.resolve(); await app.close(); });
  const owner = { Authorization: 'Bearer ' + app.key };
  async function post(path, body, headers = owner) {
    return fetch(origin + '/api' + path, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
  }
  async function get(path, headers = owner) {
    const response = await fetch(origin + '/api' + path, { headers });
    assert.equal(response.status, 200);
    return response.json();
  }
  const outsider = await app.harnesses.save({ name: '隔离的进度客户端' }, { role: 'owner', id: 'local', name: '工作台' });
  const authorization = app.harnesses.issueKey(outsider.id);
  const other = { Authorization: 'Bearer ' + authorization.key, 'X-AgentTB-Client': authorization.clientId };
  const id = randomUUID();
  const result = post('/import/github', { url: 'https://github.com/example/progress-qa' },
    { ...owner, 'X-AgentTB-Operation': id });
  await chunkSent.promise;
  let current;
  try {
    for (let i = 0; i < 40; i += 1) {
      [current] = await get('/progress');
      if (current?.done === first && current.unit === 'bytes') break;
      await sleep(30);
    }
    assert.equal(current.id, id);
    assert.equal(current.status, 'running');
    assert.equal(current.stage, '下载 GitHub 文件');
    assert.equal(current.done, first);
    assert.equal(current.total, archive.length);
    assert.deepEqual(await get('/progress', other), []);
  } finally {
    resume.resolve();
  }
  assert.equal((await result).status, 200);
  const [finished] = await get('/progress');
  assert.equal(finished.status, 'done');
  assert.equal(finished.stage, '写入库文件');
  assert.equal(finished.done, content.byteLength);
  assert.equal(finished.total, content.byteLength);
  assert.equal(finished.unit, 'bytes');
});
