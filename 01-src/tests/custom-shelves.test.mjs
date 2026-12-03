import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { callStdioMcp } from '../server/protocol.mjs';
import { OWNER } from '../server/seed.mjs';

const output = resolve('../02-产物/23-构建与归档');
const build = join(output, 'build');
async function workspace(t, existing) {
  const parent = join(output, 'test-runs');
  await mkdir(parent, { recursive: true });
  const root = existing || await mkdtemp(join(parent, 'custom-shelves-'));
  const app = await createApp({
    data: root, publicRoot: join(build, 'public'), seed: false, background: false, native: { home: root },
    locations: { node: process.execPath, bridge: join(build, 'mcp.mjs') }
  });
  const url = await app.listen();
  await writeFile(join(root, '.runtime.json'), JSON.stringify({ url, key: app.key }));
  let stopped = false;
  async function close() { if (!stopped) { stopped = true; await app.close(); } }
  t.after(close);
  async function request(path, method = 'GET', body, actor) {
    const response = await fetch(url + '/api' + path, {
      method, headers: {
        Authorization: 'Bearer ' + (actor?.key || app.key),
        'Content-Type': 'application/json', ...(actor && { 'X-AgentTB-Client': actor.clientId })
      }, body: body && JSON.stringify(body)
    });
    return { status: response.status, value: await response.json() };
  }
  async function ok(...args) { const r = await request(...args); assert.equal(r.status, 200, JSON.stringify(r.value)); return r.value; }
  return { ...app, root, close, ok, request };
}

test('custom shelf names are library-scoped, retain members through rename and suspension and never change grants', async (t) => {
  const a = await workspace(t);
  const shelf = await a.ok('/shelves', 'POST', { collection: 'config', label: '  品牌口吻  ' });
  assert.equal(shelf.label, '品牌口吻'); assert.equal(shelf.baseId, 'prompt');
  assert.equal((await a.request('/shelves', 'POST', { collection: 'config', label: '品牌口吻' })).status, 409);
  assert.equal((await a.request('/shelves', 'POST', { collection: 'config', label: '规则提示词' })).status, 409);
  assert.equal((await a.request('/shelves', 'POST', { collection: 'config', label: '色彩', baseId: 'shot' })).status, 422);
  await a.ok('/shelves', 'POST', { collection: 'creative', label: '品牌口吻' });
  const endpoint = '/shelves/' + shelf.id;
  const payload = { name: '口播风格', collection: 'config', shelf: shelf.id, content: '简洁，使用主动语态。' };
  const item = (await a.ok('/assets', 'POST', payload)).assets[0];
  assert.equal(item.type, 'prompt'); assert.equal(item.customShelfId, shelf.id);
  assert.equal((await a.request('/assets', 'POST', { ...payload, collection: 'creative' })).status, 422);
  const initialFolder = await a.ok('/directory?item=asset-' + item.id);
  assert.match(initialFolder.path, /品牌口吻/);
  const changed = await a.ok(endpoint, 'PATCH', { label: '品牌语气', revision: shelf.revision });
  assert.equal((await a.request(endpoint, 'PATCH', { revision: shelf.revision, label: 'stale' })).status, 409);
  const current = (await a.ok('/assets?shelf=' + shelf.id))[0];
  assert.equal(current.id, item.id); assert.equal(current.customShelfLabel, '品牌语气');
  assert.equal(current.revision, item.revision);
  assert.match((await a.ok('/directory?item=asset-' + item.id)).path, /品牌语气/);
  const off = await a.ok(endpoint, 'PATCH', { revision: changed.revision, archived: true });
  assert.equal((await a.request('/assets', 'POST', payload)).status, 422);
  assert.equal((await a.ok('/assets/' + item.id + '/read', 'POST', {})).result, '简洁，使用主动语态。');
  assert.equal((await a.ok('/assets?shelf=' + shelf.id)).length, 1);
  await a.ok(endpoint, 'PATCH', { revision: off.revision, archived: false });
  const other = (await a.ok('/assets', 'POST', { type: 'prompt', name: '已录入的台词' })).assets[0];
  const member = endpoint + '/members';
  await a.ok(member, 'POST', { kind: 'asset', id: other.id, previousShelfId: '' });
  assert.equal((await a.request(member, 'POST', { kind: 'asset', id: other.id, previousShelfId: '' })).status, 409);
  await a.ok(member, 'POST', { kind: 'asset', id: other.id, detach: true });
  assert.equal((await a.ok('/assets/' + other.id)).customShelfId, undefined);
  const h = a.harnesses.issueKey(a.harnesses.save({ name: '目录读者' }, OWNER).id);
  assert.equal((await a.request('/shelves', 'POST', { collection: 'config', label: '未经授权' }, h)).status, 403);
  assert.equal((await a.ok('/discover?q=' + encodeURIComponent('品牌语气'), 'GET', undefined, h)).items[0].id, item.id);
  await a.ok('/assets/' + item.id, 'PATCH', { revision: item.revision, scopes: [] });
  assert.equal((await a.ok('/discover?shelf=' + shelf.id, 'GET', undefined, h)).total, 0);
});

test('free-form categories, compound imports and project references respect their parent and reuse the same item', async t => {
  const a = await workspace(t);
  const generic = await a.ok('/shelves', 'POST', { label: '调色预设', collection: 'creative', baseId: 'generic' });
  const rel = { collection: 'creative', shelf: generic.id, type: 'resource' };
  const folder = await mkdtemp(join(a.root, 'original-'));
  const source = join(folder, '电影风格.cube'); await writeFile(source, 'LUT_3D_SIZE 2');
  const input = { ...rel, path: source, mode: 'copy' };
  const local = await a.ok('/import/local', 'POST', input);
  const again = await a.ok('/import/local', 'POST', input);
  assert.equal(again.assets[0].id, local.assets[0].id); assert.equal(again.assets[0].customShelfId, generic.id);
  const blob = await a.ok('/import/upload', 'POST', { ...rel, filename: '胶片.cube', data: Buffer.from('LUT_3D_SIZE 32').toString('base64') });
  assert.equal(blob.assets[0].customShelfLabel, generic.label);
  await a.ok('/settings', 'PATCH', { offline: true });
  const repo = await a.ok('/import/github', 'POST', { ...rel, url: 'https://github.com/example/film-luts', mode: 'reference' });
  assert.equal(repo.assets[0].available, false);
  const proj = await a.ok('/projects', 'POST', { url: 'https://example.org/palette' });
  const link = await a.ok('/projects/' + proj.id + '/register', 'POST', { ...rel, revision: proj.revision });
  assert.equal((await a.ok('/assets/' + link.assetId)).customShelfId, generic.id);
  const prompt = (await a.ok('/assets', 'POST', { name: '指令', type: 'prompt' })).assets[0];
  assert.equal((await a.request('/shelves/' + generic.id + '/members', 'POST', { kind: 'asset', id: prompt.id })).status, 422);
  const invalid = await a.request('/assets', 'POST', { type: 'resource', name: '无归属' });
  assert.equal(invalid.status, 422);
  const settings = await a.ok('/bootstrap');
  assert.equal(settings.shelfMembers['asset-' + local.assets[0].id], generic.id);
});

test('native editors and portable packets preserve custom definitions including empty and retired types, without migrating host credentials', async t => {
  const a = await workspace(t), dst = await workspace(t);
  const create = (collection, baseId, label) => a.ok('/shelves', 'POST', { collection, baseId, label });
  const roleShelf = await create('config', 'profile', '编导角色'),
    flowShelf = await create('automations', 'agent-flow', '审核编排'), bookShelf = await create('docs', 'knowledge-book', '品牌资料库'),
    noteShelf = await create('docs', 'memory', '片场交接'), hostShelf = await create('services', 'harness', '内部软件');
  await create('runtime', 'generic', '待用引擎'); const promptShelf = await create('config', 'prompt', '话术');
  const profile = await a.ok('/profiles', 'POST', { name: '导演', customShelfId: roleShelf.id });
  await a.ok('/flows', 'POST', { name: '校对', kind: 'workflow', customShelfId: flowShelf.id, nodes: [{ id: 'begin', type: 'input', config: {} }], edges: [] });
  assert.equal((await a.request('/profiles', 'POST', { name: '错误角色', customShelfId: flowShelf.id })).status, 422);
  const book = await a.ok('/books', 'POST', { name: '资料', kind: 'knowledge', customShelfId: bookShelf.id });
  const note = await a.ok('/books/' + book.id + '/entries', 'POST', { title: '镜头', body: '注意光线', customShelfId: noteShelf.id });
  const host = await a.ok('/harnesses/author', 'POST', { name: '自研程序', customShelfId: hostShelf.id });
  assert.ok(host.key);
  const asset = (await a.ok('/assets', 'POST', { collection: 'config', shelf: promptShelf.id, name: '讲解词' })).assets[0];
  await a.ok('/shelves/' + roleShelf.id, 'PATCH', { revision: roleShelf.revision, archived: true });
  const blob = await exportLibrary(a.store, a.catalog, 'references', OWNER);
  const common = await dst.ok('/shelves', 'POST', { collection: 'config', baseId: 'prompt', label: '话术' });
  await importLibrary(dst.store, dst.catalog, blob, OWNER);
  await importLibrary(dst.store, dst.catalog, blob, OWNER);
  const result = await dst.ok('/bootstrap');
  assert.equal(result.customShelves.length, 7);
  assert.equal(result.shelfMembers['profile-' + profile.id], roleShelf.id);
  assert.equal(result.shelfMembers['entry-' + note.id], noteShelf.id);
  assert.equal(result.shelfMembers['asset-' + asset.id], common.id);
  assert.ok(result.customShelves.find(s => s.id === roleShelf.id).archived);
  assert.equal(result.harnesses.length, 0); assert.equal(result.flows.length, 2);
  assert.equal(Object.values(result.shelfMembers).filter(k => k === noteShelf.id).length, 2);
  const collide = await workspace(t);
  await collide.ok('/shelves', 'POST', { collection: 'config', baseId: 'rule', label: '话术' });
  await importLibrary(collide.store, collide.catalog, blob, OWNER);
  await importLibrary(collide.store, collide.catalog, blob, OWNER);
  const names = (await collide.ok('/shelves')).filter(s => s.collection === 'config' && s.label.startsWith('话术'));
  assert.deepEqual(new Set(names.map(s => s.label)), new Set(['话术', '话术（导入）']));
  assert.equal((await collide.ok('/assets/' + asset.id)).customShelfLabel, '话术（导入）');
  const before = await dst.ok('/shelves');
  const { unpackZip, packZip } = await import('../server/files.mjs');
  const unpacked = new Map(unpackZip(blob)), manifest = JSON.parse(Buffer.from(unpacked.get('manifest.json')).toString('utf8'));
  manifest.shelfMembers[0].shelfId = 'shelf_missing'; unpacked.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  await assert.rejects(importLibrary(dst.store, dst.catalog, packZip([...unpacked]), OWNER));
  assert.deepEqual(await dst.ok('/shelves'), before);
});

test('custom types are available after restart through the normal CLI and MCP discovery paths', async t => {
  const one = await workspace(t), shelf = await one.ok('/shelves', 'POST', { collection: 'tools', label: '团队脚本', baseId: 'script' });
  const client = one.harnesses.issueKey(one.harnesses.save({ name: 'QA' }, OWNER).id);
  const created = (await one.ok('/assets', 'POST', { name: '导出提要', collection: 'tools', shelf: shelf.id, file: 'tool.mjs', content: 'export default 42;' })).assets[0];
  await one.close(); const two = await workspace(t, one.root);
  const env = { ...process.env, AGENTTB_CLIENT_KEY: client.key };
  const cli = await promisify(execFile)(process.execPath, [join(build, 'cli.mjs'), 'find', '--shelf', shelf.id, '--data', two.root, '--client', client.clientId, '--no-start'], { env, windowsHide: true });
  assert.deepEqual(JSON.parse(cli.stdout).items.map(i => i.id), [created.id]);
  const result = await callStdioMcp(process.execPath, [join(build, 'mcp.mjs'), '--data', two.root, '--client', client.clientId], { env, cwd: two.root }, 'agenttb_find_assets', { shelf: shelf.id }, 5000);
  assert.equal(result.isError, undefined);
  assert.equal(JSON.parse(result.content[0].text).items[0].shelfName, '团队脚本');
});
