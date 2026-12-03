import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { zipSync } from 'fflate';
import { unpackZip } from '../server/files.mjs';
import { createApp } from '../server/app.mjs';
import { readConnection } from '../server/native-connections.mjs';
import { configFile } from '../server/native-sources.mjs';
import { callStdioMcp } from '../server/protocol.mjs';
import { OWNER } from '../server/seed.mjs';
import { canInsertStep, insertStep, orderedSteps } from '../shared/steps.mjs';

const testRoot = resolve('../02-产物/23-构建与归档', 'v02', 'native-fixtures');
const skill = '---\nname: local-test-skill\ndescription: Offline test skill\n---\n\n# Test\n';
const json = (data) => JSON.stringify(data, null, 2);

async function put(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value, 'utf8');
}

async function fixture(t) {
  await mkdir(testRoot, { recursive: true });
  const root = await mkdtemp(join(await realpath(testRoot), 'temporary-'));
  const home = join(root, 'home');
  const roaming = join(home, 'AppData', 'Roaming');
  const local = join(home, 'AppData', 'Local');
  const obsidian = join(root, 'vault');
  const data = join(root, 'Library');
  const app = await createApp({ data, publicRoot: resolve('../02-产物/23-构建与归档/build/public'), seed: false, background: false,
    native: { home, roaming, local, obsidian }, locations: { node: process.execPath, bridge: resolve('../02-产物/23-构建与归档/build/mcp.mjs') } });
  const url = await app.listen();
  await put(join(data, '.runtime.json'), json({ url, key: app.key }));
  t.after(() => app.close());
  return { ...app, url, home, obsidian, root };
}

test('software connections preserve neighboring settings and the scoped MCP round trip', async (t) => {
  const app = await fixture(t);
  const configs = {
    codex: ['[mcp_servers.other]\ncommand = "fixture-other"\n', 'toml'],
    claude: ['{\n  // Preserve this setting\n  "mcpServers": {"other": {"command":"fixture-other"}},\n}\n', 'json'],
    hermes: ['mcp_servers:\n  other:\n    command: fixture-other # keep\n', 'yaml'],
    deepseek: ['- id: keep\n  name: local-test\n  config: {enabled: true}\n', 'yaml'],
    devin: ['{"mcpServers":{"other":{"command":"fixture-other"}}}\n', 'json'],
  };
  for (const [host, [original, syntax]] of Object.entries(configs)) {
    const spec = app.software.spec(host);
    await mkdir(spec.root, { recursive: true });
    await put(spec.connection.path, original);
    const before = await configFile(spec.connection.path, syntax);
    assert.equal((await app.software.status(spec)).connected, false);
    assert.equal((await app.software.connect(host, OWNER)).connected, true);
    const written = await configFile(spec.connection.path, syntax);
    if (host === 'deepseek') assert.deepEqual(written[0], before[0]);
    else assert.deepEqual(written[spec.connection.key].other, before[spec.connection.key].other);
    if (host === 'claude' || host === 'hermes') assert.match(await readFile(spec.connection.path, 'utf8'), /keep|Preserve this setting/);
    assert.ok((await app.software.test(host, OWNER)).testedAt);
    assert.equal((await app.software.connect(host, OWNER)).connected, true);
  }
  const codex = app.software.spec('codex');
  assert.equal(codex.skills, join(app.home, '.agents', 'skills'));
  const claude = app.software.spec('claude');
  const asset = (await app.catalog.create({ name: 'Scoped sample', type: 'skill', file: 'SKILL.md', content: skill }, OWNER)).assets[0];
  await app.catalog.update(asset.id, { revision: asset.revision, scopes: ['app_codex'] }, OWNER);
  const use = async (spec, tool) => {
    const entry = await readConnection(spec);
    const response = await callStdioMcp(entry.command, entry.args, { env: { ...process.env, ...entry.env } },
      'agenttb_' + tool, { id: asset.id }, 10000);
    return response;
  };
  assert.equal((await use(claude, 'download_asset')).isError, true);
  assert.equal((await use(codex, 'download_asset')).structuredContent.result.asset.id, asset.id);
  const install = await use(codex, 'install_asset');
  assert.equal(install.isError, undefined, JSON.stringify(install));
  assert.equal(install.structuredContent.result.status, 'installed');
  assert.equal(install.structuredContent.result.shared, true);
  const personal = join(codex.root, 'skills', 'local-test-skill');
  assert.equal(await readFile(join(personal, 'SKILL.md'), 'utf8'), skill);
  assert.equal((await use(codex, 'install_asset')).structuredContent.result.status, 'existing');
  assert.equal((await use(claude, 'install_asset')).isError, true);
  assert.equal((await stat(claude.skills).catch(() => null)), null);
  await rename(personal, personal + '-previous-entry');
  await put(join(personal, 'SKILL.md'), skill + 'Local edit\n');
  await assert.rejects(app.software.install('codex', asset.id, OWNER), /同名文件夹/);
  assert.match(await readFile(join(personal, 'SKILL.md'), 'utf8'), /Local edit/);
});


test('connected hosts share new skills by file identity and keep independent revocation and native originals', async t => {
  const app = await fixture(t);
  const names = ['codex','deepseek','claude'];
  async function api(path, method, body) {
    const res = await fetch(app.url + '/api' + path, { method, headers:{ Authorization:'Bearer ' + app.key, 'Content-Type':'application/json' }, body: body && JSON.stringify(body) });
    const value = await res.json();
    assert.ok(res.ok, JSON.stringify(value));
    return value;
  }
  for (const name of names) {
    const spec = app.software.spec(name);
    await mkdir(spec.root, { recursive: true });
    await api('/software/' + name + '/connect', 'POST', { autoShare: true });
  }
  const foreign = join(app.software.spec('deepseek').skills, 'kept-name', 'SKILL.md');
  await put(foreign, skill.replace('local-test-skill','user-existing'));
  await app.catalog.create({ name:'conflict', type:'skill', content:skill.replace('local-test-skill','user-existing') }, OWNER);
  assert.equal(await readFile(foreign,'utf8'), skill.replace('local-test-skill','user-existing'));
  const asset = (await app.catalog.create({ name:'shared', type:'skill', content:skill }, OWNER)).assets[0];
  const url = '/assets/' + asset.id;
  const paths = {};
  for (const host of names) {
    const entry = await api(url + '/' + host + '-share','GET');
    assert.equal(entry.status,'shared',host);
    paths[host] = join(entry.destination,'SKILL.md');
  }
  async function verify(content) {
    const file = await app.catalog.referenceFile(app.catalog.asset(asset.id,OWNER),'SKILL.md');
    const source = await stat(file.path,{bigint:true});
    for (const path of Object.values(paths)) {
      const actual = await stat(path,{bigint:true});
      assert.deepEqual([actual.dev,actual.ino],[source.dev,source.ino]);
      assert.equal(await readFile(path,'utf8'),content);
    }
  }
  await verify(skill);
  const updated = skill + '修订二';
  await api(url + '/text','PUT',{revision:asset.revision,path:'SKILL.md',content:updated});
  await verify(updated);
  const next = app.catalog.asset(asset.id,OWNER);
  await api(url,'PATCH',{revision:next.revision,scopes:['app_codex','app_claude']});
  await assert.rejects(readFile(paths.deepseek), {code:'ENOENT'});
  assert.equal(await readFile(paths.codex,'utf8'),updated);
  assert.equal(await readFile(paths.claude,'utf8'),updated);
  await api('/software/codex/auto-share','POST',{enabled:false});
  await assert.rejects(readFile(paths.codex),{code:'ENOENT'});
  await api('/software/codex/auto-share','POST',{enabled:true});
  assert.equal(await readFile(paths.codex,'utf8'),updated);
  await api(url + '/codex-share','DELETE');
  await api(url + '/text','PUT',{revision:app.catalog.asset(asset.id,OWNER).revision,path:'SKILL.md',content:skill});
  await assert.rejects(readFile(paths.codex),{code:'ENOENT'});
  assert.equal(await readFile(paths.claude,'utf8'),skill);
  assert.equal(await readFile(foreign,'utf8'),skill.replace('local-test-skill','user-existing'));
});

test('MCP advertises individual authorized runners, checks their input and rejects stale calls on revocation', async t => {
  const app = await fixture(t);
  function identity(host) {
    app.harnesses.save({ name:host,kind:host },OWNER,'app_'+host);
    return app.harnesses.issueKey('app_'+host);
  }
  const codex = identity('codex'), deepseek = identity('deepseek');
  const inputSchema = {type:'object',properties:{text:{type:'string',description:'原始文本'}},required:['text'],additionalProperties:false};
  const create = name => app.catalog.create({name,type:'script',file:'entry.mjs',content:"import fs from 'node:fs'; console.log(JSON.stringify(JSON.parse(fs.readFileSync(0,'utf8')).text));"},
    OWNER,{id:name,runner:{kind:'cli',engine:'agenttb-node',entry:'entry.mjs',args:[],timeout:8000,inputSchema},trusted:true});
  const asset = (await create('direct_fixture')).assets[0];
  const denied = (await create('denied_fixture')).assets[0];
  app.catalog.update(denied.id,{revision:denied.revision,scopes:[]},OWNER);
  const pending = (await create('untrusted_fixture')).assets[0];
  app.catalog.update(pending.id,{revision:pending.revision,trusted:false},OWNER);
  function client(identity) {
    const child = spawn(process.execPath,[resolve('../02-产物/23-构建与归档/build/mcp.mjs'),'--data',app.store.root,'--client',identity.clientId],
      {env:{...process.env,AGENTTB_CLIENT_KEY:identity.key},stdio:['pipe','pipe','ignore'],windowsHide:true});
    t.after(() => { child.stdin.end(); });
    const lines = createInterface({input:child.stdout});
    const pending = new Map();
    let sequence = 0;
    let changed;
    const notification = new Promise(done => { changed = done; });
    lines.on('line', line => {
      const reply = JSON.parse(line);
      if (reply.method === 'notifications/tools/list_changed') changed();
      if (reply.id !== undefined) { pending.get(reply.id)?.(reply); pending.delete(reply.id); }
    });
    const rpc = (method,params={}) => new Promise((done,fail) => {
      const id = ++sequence;
      const timeout = setTimeout(() => fail(Error('MCP timeout: ' + method)),8000);
      pending.set(id, reply => { clearTimeout(timeout); done(reply.result); });
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params}) + '\n');
    });
    return {rpc,notification};
  }
  const clients = [client(codex),client(deepseek)];
  const invoke = (host,args) => host.rpc('tools/call',{name:'use_direct_fixture',arguments:args});
  for (const host of clients) {
    assert.equal((await host.rpc('initialize',{protocolVersion:'2025-11-25'})).capabilities.tools.listChanged,true);
    const list = (await host.rpc('tools/list')).tools;
    assert.equal(list.find(x=>x.name==='use_direct_fixture').title,asset.name);
    assert.deepEqual(list.find(x=>x.name==='use_direct_fixture').inputSchema,inputSchema);
    assert.equal(list.some(x=>x.name==='use_denied_fixture'||x.name==='use_untrusted_fixture'),false);
    assert.match((await invoke(host,{text:'真实输入'})).content[0].text,/真实输入/);
    assert.equal((await invoke(host,{unknown:'错参'})).isError,true);
  }
  app.catalog.update(asset.id,{revision:asset.revision,scopes:[codex.clientId]},OWNER);
  assert.equal((await invoke(clients[1],{text:'旧缓存'})).isError,true);
  assert.equal((await invoke(clients[0],{text:'仍授权'})).isError,undefined);
  await Promise.race([clients[1].notification,new Promise((_,fail)=>{const timer=setTimeout(()=>fail(Error('列表变更未送达')),8500);timer.unref();})]);
  assert.equal((await clients[1].rpc('tools/list')).tools.some(x=>x.name==='use_direct_fixture'),false);
  const log = app.store.events({asset:asset.id});
  assert.ok(log.some(x=>x.entryPoint==='direct_tool' && x.clientId===deepseek.clientId && x.status==='denied'));
});

test('native imports merge duplicate Skill sources, retain revisions, and redact configuration values', async (t) => {
  const app = await fixture(t);
  const codex = app.software.spec('codex');
  const dsh = app.software.spec('deepseek');
  const playbooks = join(app.software.spec('devin').root, 'cli', 'plugins');
  const fakeToken = 'fixture-secret-value';
  await put(codex.connection.path, '[mcp_servers.local]\ncommand = "test-client"\nargs = ["' + fakeToken + '"]\n' +
    '[mcp_servers.local.env]\nDEMO_TOKEN = "' + fakeToken + '"\n');
  const legacy = join(codex.root, 'skills', 'local-test-skill');
  await put(join(legacy, 'SKILL.md'), skill);
  await put(join(legacy, '.env'), fakeToken);
  await put(join(dsh.skills, 'local-test-skill', 'SKILL.md'), skill);
  await put(join(codex.root, 'AGENTS.md'), 'Personal fixture rules');
  await put(join(playbooks, 'lock.json'), json({ resolved: [{ name: 'devin-playbooks', version_dir: '1.0.0' }] }));
  const playbook = join(playbooks, 'cache', 'account-playbooks', '1.0.0');
  await put(join(playbook, '.devin-plugin', 'plugin.json'), '{"name":"devin-playbooks","version":"1.0.0"}');
  await put(join(playbook, 'skills', 'demo-playbook', 'SKILL.md'), skill.replace('local-test-skill', 'demo-playbook'));

  const codexImport = await app.software.importEntries('codex', {}, OWNER);
  assert.equal(codexImport.results.length, 3);
  assert.ok(codexImport.results.every((item) => item.status === 'imported'));
  const skillEntry = codexImport.results.find((item) => item.type === 'skill');
  const shared = (await app.software.importEntries('deepseek', {}, OWNER)).results.find((item) => item.type === 'skill');
  assert.equal(shared.status, 'reused');
  assert.equal(shared.assetId, skillEntry.assetId);
  const asset = app.catalog.asset(shared.assetId, OWNER);
  assert.deepEqual(asset.origins.map((origin) => origin.host), ['codex', 'deepseek']);
  assert.deepEqual((await app.catalog.files(asset)).map((item) => item.path), ['SKILL.md']);
  const scopedView = app.catalog.assetView(asset, undefined, { role: 'agent', id: 'app_deepseek' });
  assert.equal('path' in scopedView.origins[0], false);
  assert.deepEqual(app.catalog.asset(codexImport.results.find((item) => item.type === 'rule').assetId).scopes, []);

  const mcp = app.catalog.asset(codexImport.results.find((item) => item.type === 'mcp').assetId);
  const config = await readFile((await app.catalog.referenceFile(mcp, mcp.file)).path, 'utf8');
  assert.doesNotMatch(config, new RegExp(fakeToken));
  assert.match(config, /DEMO_TOKEN/);
  await assert.rejects(app.catalog.editFile(mcp.id, { revision: mcp.revision, path: mcp.file, content: '' }, OWNER), /只读/);
  await put(join(dsh.skills, 'local-test-skill', 'SKILL.md'), skill + 'Second revision\n');
  const revision = (await app.software.importEntries('deepseek', {}, OWNER)).results.find((item) => item.type === 'skill');
  assert.equal(revision.status, 'imported');
  assert.notEqual(revision.assetId, shared.assetId);
  await app.software.importEntries('devin', {}, OWNER);
  assert.ok(app.catalog.list().some((item) => item.subtype === 'playbook' && item.type === 'skill'));

  const note = join(app.obsidian, 'personal.md');
  await put(note, 'A selected private note.');
  const memory = await app.software.remember({ path: note, scope: 'Fixture project' }, OWNER);
  assert.equal(app.catalog.asset(memory.assetId).readonly, true);
  assert.deepEqual(app.catalog.asset(memory.assetId).scopes, []);
  await assert.rejects(app.software.remember({ path: join(codex.root, 'AGENTS.md') }, OWNER), /Obsidian/);
});

test('Windows ZIP paths preserve files after validation and normalization', () => {
  const archive = zipSync({ 'solidworks bundle\\SKILL.md': Buffer.from(skill), 'solidworks bundle\\scripts\\test.py': Buffer.from('pass') });
  assert.deepEqual(unpackZip(archive).map(([path, content]) => [path, Buffer.from(content).toString('utf8')]),
    [['solidworks bundle/SKILL.md', skill], ['solidworks bundle/scripts/test.py', 'pass']]);
});

test('steps project the saved graph and keep existing wiring when appending an action', () => {
  const node = (id, type, config) => ({ id, title: id, type, position: { x: 0, y: 0 }, config });
  const edge = (source, target) => ({ id: source + '_' + target, source, target, sourceHandle: 'out', targetHandle: 'in' });
  const graph = {
    nodes: [node('title', 'input', { value: { title: 'Fixture' } }), node('shot', 'asset', { assetId: 'shot' }),
      node('generate', 'tool', { assetId: 'script', args: { title: '{{nodes.title.title}}' } }),
      node('save', 'output', { value: '{{nodes.generate.markdown}}', file: 'fixture.md' })],
    edges: [edge('title', 'generate'), edge('shot', 'generate'), edge('generate', 'save')],
  };
  const before = structuredClone(graph);
  assert.deepEqual(orderedSteps(graph.nodes, graph.edges).order.map((item) => item.id), ['title', 'shot', 'generate', 'save']);
  const next = insertStep(graph, { type: 'template', source: 'generate', id: 'new_step' });
  assert.deepEqual(graph, before);
  assert.deepEqual(next.edges.slice(0, 3), graph.edges);
  assert.equal(next.nodes.find((item) => item.id === 'save').config.file, 'fixture.md');
  assert.equal(next.nodes.find((item) => item.id === 'save').config.value, '{{nodes.new_step}}');
  assert.equal(orderedSteps(next.nodes, next.edges).valid, true);
  const condition = { ...graph, nodes: [...graph.nodes, node('gate', 'condition', {})] };
  assert.equal(canInsertStep(condition.nodes, condition.edges), false);
});
