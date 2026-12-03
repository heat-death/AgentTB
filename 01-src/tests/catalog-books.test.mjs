import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, stat, readdir } from 'node:fs/promises';
import { join, resolve, dirname, relative } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { OWNER } from '../server/seed.mjs';
import { callStdioMcp } from '../server/protocol.mjs';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { COLLECTIONS, assetShelves } from '../shared/catalog.mjs';

const outputs = resolve('../02-产物/23-构建与归档'), dist = join(outputs, 'build');
async function fixture(t) {
  const parent = join(outputs, 'test-runs');
  await mkdir(parent, { recursive: true }); const root = await mkdtemp(join(parent, 'catalog-books-')), data = join(root, 'Library');
  const app = await createApp({ data, publicRoot: join(dist, 'public'), background: false, seed: false, native: { home: root } });
  const url = await app.listen();
  await writeFile(join(data, '.runtime.json'), JSON.stringify({ url, key: app.key }));
  t.after(() => app.close());
  async function request(path, method = 'GET', body, auth) {
    const res = await fetch(url + '/api' + path, {
      method, headers: {
        Authorization: 'Bearer ' + (auth?.key || app.key), 'Content-Type': 'application/json',
        ...(auth && { 'X-AgentTB-Client': auth.clientId })
      }, body: body && JSON.stringify(body)
    });
    return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
  }
  async function ok(...args) { const r = await request(...args); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }
  const agent = name => app.harnesses.issueKey(app.harnesses.save({ name }, OWNER).id);
  return { ...app, root, data, url, request, ok, agent };
}

test('seven catalog groups constrain create and import, preserve specific types and roles as prompt records', async t => {
  const a = await fixture(t);
  assert.deepEqual(COLLECTIONS.map(g => g.label), ['工具与扩展', '指令与身份', '知识、记忆与验证', '创作资产', '工作流与自动化', '代码与运行依赖', '软件与服务接入']);
  const creative = COLLECTIONS.find(g => g.id === 'creative');
  assert.deepEqual(creative.shelves.map(s => s.id), ['shot', 'motion', 'audio', 'media', 'font', 'model3d', 'template']);
  for (const payload of [{ type: 'skill', shelf: 'skill' }, { type: 'skill' }, { type: 'motion', shelf: 'shot' }]) {
    assert.equal((await a.request('/assets', 'POST', { name: 'wrong', collection: 'creative', ...payload })).status, 422);
  }
  assert.equal(a.store.list('asset').length, 0);
  const created = await a.ok('/assets', 'POST', { name: '推镜', collection: 'creative', shelf: 'shot', type: 'shot', purposes: ['video', 'office'] });
  assert.deepEqual(assetShelves(created.assets[0]), ['shot']);
  const folder = join(a.root, 'mixed'); await mkdir(join(folder, 'shots'), { recursive: true });
  await writeFile(join(folder, 'SKILL.md'), '---\nname: hi\ndescription: hi\n---\nDo something');
  await writeFile(join(folder, 'shots', '镜头.md'), '# 摇镜\n一段镜头说明');
  const imported = await a.ok('/import/local', 'POST', { collection: 'creative', mode: 'copy', path: folder });
  assert.deepEqual(imported.assets.map(x => x.type), ['shot']);
  const other = await a.ok('/import/local', 'POST', { collection: 'tools', mode: 'copy', path: folder });
  assert.deepEqual(other.assets.map(x => x.type), ['skill']); assert.equal(other.source.id, imported.source.id);
  await a.ok('/profiles', 'POST', { name: '编导', purposes: ['office'] });
  assert.deepEqual((await a.ok('/bootstrap')).profiles[0].purposes, ['office']);
});

test('authenticated agents append and query structured memory using MCP and CLI; read grants and role membership remain distinct', async t => {
  const a = await fixture(t), writer = a.agent('编导'), reader = a.agent('审片'), stranger = a.agent('其他项目');
  const book = await a.ok('/books', 'POST', { name: '项目记忆', readers: [reader.clientId], writers: [writer.clientId] });
  assert.equal(book.kind, 'memory');
  const role = await a.ok('/profiles', 'POST', { name: '编导角色', bookIds: [book.id], harnessIds: [writer.clientId, reader.clientId, stranger.clientId] });
  assert.deepEqual((await a.ok('/profiles/' + role.id + '/context', 'GET', undefined, stranger)).libraries, []);
  const args = { id: book.id, title: '镜头约定', body: '保留三秒定格', kind: '决策', context: '产品短片', tags: ['交付'], requestId: 'take-1' };
  async function mcp(client, name, params) {
    const r = await callStdioMcp(process.execPath, [join(dist, 'mcp.mjs'), '--data', a.data, '--client', client.clientId],
      { cwd: a.data, env: { ...process.env, AGENTTB_CLIENT_KEY: client.key } }, name, params, 5000);
    assert.equal(r.isError, undefined, JSON.stringify(r.content)); return JSON.parse(r.content[0].text);
  }
  const note = await mcp(writer, 'agenttb_append_memory', args);
  assert.equal(note.author.id, writer.clientId); assert.equal(note.author.name, '编导');
  assert.equal((await mcp(writer, 'agenttb_append_memory', args)).id, note.id);
  assert.equal((await a.request('/books/' + book.id + '/entries', 'POST', args, reader)).status, 403);
  assert.equal((await a.request('/books/' + book.id + '/entries', 'GET', undefined, stranger)).status, 404);
  assert.equal((await a.ok('/books/' + book.id + '/entries?q=' + encodeURIComponent('定格'), 'GET', undefined, reader)).total, 1);
  const cli = await promisify(execFile)(process.execPath, [join(dist, 'cli.mjs'), 'memory', book.id, note.id, '--data', a.data, '--client', reader.clientId, '--no-start'],
    { env: { ...process.env, AGENTTB_CLIENT_KEY: reader.key }, windowsHide: true }); assert.equal(JSON.parse(cli.stdout).body, args.body);
  const archived = await a.ok('/books/' + book.id + '/entries/' + note.id, 'PATCH', { revision: note.revision, archived: true });
  assert.equal((await a.request('/books/' + book.id + '/entries/' + note.id, 'GET', undefined, reader)).status, 404);
  await a.ok('/books/' + book.id + '/entries/' + note.id, 'PATCH', { revision: archived.revision, archived: false });
  const revoked = await a.ok('/books/' + book.id, 'PATCH', { revision: book.revision, readers: [] });
  assert.equal((await a.request('/books/' + book.id, 'GET', undefined, reader)).status, 404);
  assert.equal((await a.ok('/books/' + book.id + '/entries', 'GET', undefined, writer)).total, 1);
  await a.ok('/books/' + book.id, 'PATCH', { revision: revoked.revision, archived: true });
  assert.equal((await a.ok('/books?archived=true')).length, 1);
});

test('imported folders are copies, linked documents reflect edits, and portable books remap identities and reset grants', async t => {
  const a = await fixture(t), external = join(a.root, '外部文档库');
  await mkdir(join(external, '规范'), { recursive: true }); await writeFile(join(external, '规范', '约定.md'), '版本甲');
  await writeFile(join(external, '附件.pdf'), Buffer.from('%PDF-sample'));
  const writer = a.agent('Writer');
  const make = mode => a.ok('/books', 'POST', { name: mode === 'copy' ? '知识副本' : '工作记忆', kind: mode === 'copy' ? 'knowledge' : 'memory', writers: [writer.clientId], source: { mode, path: external } });
  const copied = await make('copy'), linked = await make('link');
  const lookup = async (app, b, title) => (await app.ok('/books/' + b.id + '/entries?q=' + encodeURIComponent(title))).items[0];
  assert.equal(copied.documentCount, 2); const first = await lookup(a, linked, '约定');
  await writeFile(join(external, '规范', '约定.md'), '版本乙');
  assert.equal((await a.ok('/books/' + linked.id + '/entries/' + first.id, 'GET', undefined, writer)).body, '版本乙');
  assert.equal((await a.ok('/books/' + copied.id + '/entries/' + (await lookup(a, copied, '约定')).id)).body, '版本甲');
  await writeFile(join(external, '新增.txt'), '文本'); const fresh = await a.ok('/books/' + linked.id, 'PATCH', { revision: linked.revision, refresh: true });
  assert.equal(fresh.documentCount, 3); assert.equal((await lookup(a, linked, '约定')).id, first.id);
  const pdf = await lookup(a, copied, '附件'); assert.equal(await a.ok('/books/' + copied.id + '/file/' + pdf.id), '%PDF-sample');
  await a.ok('/books/' + linked.id + '/entries', 'POST', { title: '交接', body: '已核对', kind: '交接', author: { name: '伪造' } }, writer);
  const profile = await a.ok('/profiles', 'POST', { name: '联动角色', bookIds: [linked.id] });
  const dst = await fixture(t);
  const full = await exportLibrary(a.store, a.catalog, 'full', OWNER);
  await importLibrary(dst.store, dst.catalog, full, OWNER); await importLibrary(dst.store, dst.catalog, full, OWNER);
  const restored = await dst.ok('/books'); assert.equal(restored.length, 4);
  assert.ok(restored.every(b => b.source.mode === 'copy' && !b.writers.length && !b.readers.length));
  const roles = await dst.ok('/profiles'); assert.equal(new Set(roles.flatMap(r => r.bookIds)).size, 2);
  for (const r of roles) {
    const b = restored.find(x => x.id === r.bookIds[0]); const note = await lookup(dst, b, '交接'); assert.equal(note.author.name, 'Writer');
    assert.equal((await dst.ok('/books/' + b.id + '/entries/' + (await lookup(dst, b, '约定')).id)).body, '版本乙');
  }
  const refs = await exportLibrary(a.store, a.catalog, 'references', OWNER); const detached = await fixture(t); await importLibrary(detached.store, detached.catalog, refs, OWNER);
  const lost = await detached.ok('/books/' + linked.id); assert.equal(lost.source.detached, true); assert.equal(lost.source.path, undefined);
  await detached.ok('/books/' + linked.id, 'PATCH', { revision: lost.revision, source: { mode: 'link', path: external } });
  assert.equal((await detached.ok('/books/' + linked.id + '/entries/' + first.id)).body, '版本乙');
});

test('readable directory opens actual files, preserves namesakes and user files, and follows renames, revisions and archive', async t => {
  const a = await fixture(t);
  const one = async () => (await a.ok('/assets', 'POST', { name: '摇镜', type: 'shot', content: '原始说明' })).assets[0];
  const x = await one(), y = await one();
  const directory = (id) => a.ok('/directory?item=asset-' + id);
  const first = await directory(x.id), second = await directory(y.id);
  assert.notEqual(first.path, second.path);
  assert.match(first.path, /创作资产[\\/]镜头库[\\/]摇镜/);
  const index = await readFile(join(first.path, '索引.html'), 'utf8');
  assert.ok(!index.includes(a.data)); const href = /href="([^"]+)">打开当前主文件/.exec(index)[1];
  assert.equal(await readFile(resolve(first.path, decodeURIComponent(href)), 'utf8'), '原始说明');
  if (process.platform === 'win32') assert.ok((await stat(join(first.path, '实际文件夹.lnk'))).size > 0);
  await writeFile(join(first.path, '个人备注.txt'), '留存');
  const updated = await a.ok('/assets/' + x.id, 'PATCH', { revision: x.revision, name: '跟拍' });
  const moved = await directory(x.id); assert.match(moved.path, /跟拍$/); assert.equal(await readFile(join(moved.path, '个人备注.txt'), 'utf8'), '留存');
  await a.ok('/assets/' + x.id + '/text', 'PUT', { revision: updated.revision, path: x.file, content: '新修订' });
  const editIndex = await readFile(join((await directory(x.id)).path, '索引.html'), 'utf8');
  assert.match(decodeURIComponent(editIndex), /edits/);
  const current = await a.ok('/assets/' + x.id); await a.ok('/assets/' + x.id, 'PATCH', { revision: current.revision, archived: true });
  assert.equal((await a.request('/directory?item=asset-' + x.id)).status, 404);
  assert.equal((await readdir(join(a.data, '工具目录', '已归档', '创作资产', '镜头库', '跟拍'))).includes('个人备注.txt'), true);
});
