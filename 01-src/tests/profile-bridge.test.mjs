import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { callStdioMcp } from '../server/protocol.mjs';
import { OWNER } from '../server/seed.mjs';

const output = resolve('../02-产物/23-构建与归档');
const dist = join(output, 'build');
const fixtureRoot = join(output, 'test-runs');

async function fresh(t) {
  await mkdir(fixtureRoot, { recursive: true });
  const data = await mkdtemp(join(fixtureRoot, 'profile-roundtrip-'));
  const app = await createApp({ data, publicRoot: join(dist, 'public'), seed: false, background: false,
    locations: { node: process.execPath, bridge: join(dist, 'mcp.mjs') }, native: { home: data } });
  const url = await app.listen();
  await writeFile(join(data, '.runtime.json'), JSON.stringify({ url, key: app.key }));
  t.after(() => app.close());
  return { ...app, data, url };
}

test('role memory is scoped in MCP and CLI, tracked by removal and portable across libraries', async (t) => {
  const source = await fresh(t);
  function harness(name) {
    const profile = source.harnesses.save({ name }, OWNER);
    return source.harnesses.issueKey(profile.id);
  }
  function headers(identity) {
    return { Authorization: 'Bearer ' + (identity?.key ?? source.key),
      ...(identity && { 'X-AgentTB-Client': identity.clientId }) };
  }
  async function request(path, method = 'GET', body, identity) {
    const response = await fetch(source.url + '/api' + path, { method,
      headers: { ...headers(identity), ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  }

  const codex = harness('Codex QA');
  const hermes = harness('Hermes QA');
  const content = '当前进度：等待审核。';
  const { assets: [note] } = await source.catalog.create({
    name: '项目接力记忆', type: 'knowledge', subtype: 'memory', file: 'handoff.md', content,
  }, OWNER);
  await source.catalog.update(note.id, { revision: note.revision, scopes: [codex.clientId] }, OWNER);
  const { status, body: role } = await request('/profiles', 'POST', {
    name: '策划', memoryIds: [note.id], harnessIds: [codex.clientId, hermes.clientId],
  });
  assert.equal(status, 200, JSON.stringify(role));

  async function mcp(identity, tool, args = {}) {
    const reply = await callStdioMcp(process.execPath, [join(dist, 'mcp.mjs'), '--data', source.data, '--client', identity.clientId],
      { cwd: source.data, env: { ...process.env, AGENTTB_CLIENT_KEY: identity.key } }, tool, args, 5000);
    assert.equal(reply.isError, undefined, JSON.stringify(reply));
    return reply.structuredContent?.result ?? JSON.parse(reply.content[0].text);
  }

  const roles = await mcp(codex, 'agenttb_list_profiles');
  assert.equal(roles[0].id, role.id);
  const context = await mcp(codex, 'agenttb_profile_context', { id: role.id, q: '接力' });
  assert.deepEqual(context.memory.items.map(({ id }) => id), [note.id]);
  const read = await mcp(codex, 'agenttb_read_asset', { id: note.id });
  assert.equal(read.result, content);
  const { stdout } = await promisify(execFile)(process.execPath, [
    join(dist, 'cli.mjs'), 'profile-context', role.id, '接力', '--data', source.data,
    '--client', hermes.clientId, '--no-start',
  ], { cwd: source.data, env: { ...process.env, AGENTTB_CLIENT_KEY: hermes.key }, windowsHide: true, timeout: 5000 });
  assert.deepEqual(JSON.parse(stdout).memory.items, []);
  assert.equal((await request('/assets/' + note.id, 'GET', undefined, hermes)).status, 403);
  const removal = await request('/assets/' + note.id + '/removal');
  assert.deepEqual(removal.body.profiles, [{ id: role.id, name: role.name }]);

  const bundle = await exportLibrary(source.store, source.catalog, 'full', OWNER);
  const receiver = await fresh(t);
  await importLibrary(receiver.store, receiver.catalog, bundle, OWNER);
  const second = await importLibrary(receiver.store, receiver.catalog, bundle, OWNER);
  assert.equal(second.profiles, 1);
  const rolesAfter = receiver.store.list('profile');
  assert.equal(rolesAfter.length, 2);
  assert.equal(new Set(rolesAfter.flatMap(({ memoryIds }) => memoryIds)).size, 2);
  for (const entry of rolesAfter) {
    assert.deepEqual(entry.harnessIds, []);
    assert.equal(await receiver.runtime.read(entry.memoryIds[0], {}, OWNER), content);
  }
});
