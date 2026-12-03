import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { callStdioMcp } from '../server/protocol.mjs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createApp } from '../server/app.mjs';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { OWNER } from '../server/seed.mjs';

const root = resolve('../02-产物/23-构建与归档');
async function setup(t, existingDirectory) {
  await mkdir(join(root,'test-runs'), { recursive:true });
  const data = existingDirectory || await mkdtemp(join(root,'test-runs/curation-'));
  const app = await createApp({ data, publicRoot: join(root,'build/public'), seed:false, background:false, native:{ home:data } });
  const url = await app.listen();
  let closed = false;
  async function close() { if (!closed) { closed = true; await app.close(); } }
  t.after(close);
  async function call(path, method = 'GET', data, identity) {
    const response = await fetch(url + '/api' + path, { method,
      headers: { Authorization:'Bearer ' + (identity?.key || app.key), 'Content-Type':'application/json',
        ...(identity && { 'X-AgentTB-Client':identity.clientId }) }, body:data && JSON.stringify(data) });
    return { status:response.status, value:await response.json() };
  }
  async function ok(...args) { const r = await call(...args); assert.equal(r.status,200, JSON.stringify(r.value)); return r.value; }
  return { ...app, data, call, ok, close, url };
}

async function mixed(app) {
  const folder = join(app.data,'mixed');
  const skill = (name,text) => '---\nname: ' + name + '\ndescription: ' + name + ' instructions\n---\n' + text;
  const files = {
    '.mcp.json': JSON.stringify({mcpServers:{ video:{ command:'node', args:['server.mjs'] } }}),
    '.claude-plugin/plugin.json': JSON.stringify({name:'video-tools',hooks:'./hooks/hooks.json'}),
    'hooks/hooks.json':'{"hooks":{}}', 'commands/preview.md':'# Preview a track',
    'skills/story/SKILL.md':skill('story','Write an outline and split it into scenes.'),
    'skills/captions/SKILL.md':skill('captions','Requires the video MCP. Use mcp__video__track for subtitle timing.'),
    'skills/story/references/example/SKILL.md':skill('example','Internal example.'),
  };
  for (const [path,text] of Object.entries(files)) {
    await mkdir(dirname(join(folder,path)),{recursive:true}); await writeFile(join(folder,path),text);
  }
  const result = await app.ok('/import/local','POST',{ path:folder,mode:'copy' });
  assert.equal(result.assets.length,6);
  return Object.fromEntries(result.assets.map((a) => [a.file,a]));
}

test('compound tools are classified from their actual declarations; parent scopes, alternative routes and manual corrections remain effective after changes', async (t) => {
  const app = await setup(t);
  const docs = await mixed(app);
  const skill = docs['skills/captions/SKILL.md'], story = docs['skills/story/SKILL.md'], mcp = docs['.mcp.json'], plugin = docs['.claude-plugin/plugin.json'];
  assert.equal(story.usage.mode,'independent');
  const legacy = app.store.get('asset',story.id);
  legacy.compatibility = {kind:'dependency',detail:'需要 Node.js 运行环境，可选用 MCP 预览。'};
  app.store.put('asset',legacy.id,legacy);
  const queried = await app.ok('/assets/'+story.id);
  assert.equal(queried.usage.mode,'independent');
  assert.deepEqual(skill.usage.providers.map((p) => p.id),[mcp.id]);
  for (const name of ['hooks/hooks.json','commands/preview.md']) assert.equal(docs[name].usage.providers[0].id,plugin.id);
  assert.deepEqual((await app.ok('/assets?type=skill&usage=independent')).map((a) => a.id),[story.id]);
  assert.deepEqual((await app.ok('/assets/'+mcp.id+'/relations')).provided.map((a) => a.id),[skill.id]);
  const agent = app.harnesses.issueKey(app.harnesses.save({name:'Scoped viewer'},OWNER).id);
  await app.ok('/assets/'+mcp.id,'PATCH',{ revision:mcp.revision,scopes:[] });
  assert.equal((await app.call('/assets/'+skill.id+'/read','POST',{},agent)).status,403);
  assert.equal((await app.call('/assets/'+plugin.id+'/text?path=skills/captions/SKILL.md','GET',undefined,agent)).status,403);
  assert.equal((await app.ok('/discover?type=skill&usage=dependent','GET',undefined,agent)).total,0);
  let child = await app.ok('/assets/'+skill.id,'PATCH',{revision:skill.revision,usagePinned:true,
    usageChoice:{mode:'dependent',providers:[mcp.id,plugin.id],reason:'Either provider is supported'}});
  assert.equal(child.usage.pinned,true);
  assert.match((await app.ok('/assets/'+child.id+'/read','POST',{},agent)).result,/Requires/);
  const unavailable = await app.ok('/assets/'+plugin.id,'PATCH',{revision:plugin.revision,enabled:false});
  assert.equal((await app.call('/assets/'+child.id+'/read','POST',{},agent)).status,403);
  assert.equal((await app.call('/assets/'+mcp.id,'PATCH',{revision:mcp.revision+1,usageChoice:{mode:'dependent',providers:[child.id]}})).status,400);
  const changed = await app.ok('/assets/'+child.id+'/text','PUT',{revision:child.revision,path:child.file,
    content:'---\nname: captions\ndescription: Separate use\n---\nWrite captions directly from your transcript.'});
  assert.equal(changed.usage.mode,'dependent');
  assert.equal(changed.usage.conflict,true);
  const automatic = await app.ok('/assets/'+child.id,'PATCH',{revision:changed.revision,usageChoice:null});
  assert.equal(automatic.usage.mode,'independent');
  assert.equal(automatic.usage.pinned,true);
  assert.equal(unavailable.enabled,false);
});

test('projects remain offline bookmarks, link multiple existing tools, support any web source and migrate both ways', async (t) => {
  const app = await setup(t);
  await app.ok('/settings','PATCH',{offline:true});
  const count = () => app.store.list('asset').length;
  let p = await app.ok('/projects','POST',{url:'https://huggingface.co/demo/model',links:['https://github.com/example/renderer'],
    kind:'模型',tags:['视频'],notes:'Interview demo'});
  assert.equal(p.platform,'Hugging Face'); assert.equal(p.name,'model'); assert.equal(count(),0); assert.equal(app.store.list('package').length,0);
  assert.equal((await app.call('/projects','POST',{url:p.links[0] + '/'})).status,409);
  assert.equal((await app.call('/projects','POST',{url:'javascript:alert(1)'})).status,400);
  const { project: a, assetId: model } = await app.ok('/projects/'+p.id+'/register','POST',{revision:p.revision,type:'model'});
  assert.equal((await app.ok('/assets/'+model)).source.acquisition.kind,'web');
  const { project: b, assetId: repo } = await app.ok('/projects/'+p.id+'/register','POST',{revision:a.revision,url:p.links[0],type:'library'});
  assert.equal((await app.ok('/assets/'+repo)).source.acquisition.status,'reference');
  assert.equal((await app.ok('/projects/'+p.id+'/register','POST',{revision:b.revision,url:p.links[0],type:'library'})).assetId,repo);
  assert.equal(count(),2); assert.equal((await app.ok('/assets/'+repo+'/removal')).projects[0].id,p.id);
  assert.equal((await app.call('/projects/'+p.id,'PATCH',{revision:1,notes:'stale'})).status,409);
  const client = app.harnesses.issueKey(app.harnesses.save({name:'Agent'},OWNER).id);
  assert.equal((await app.call('/projects','GET',undefined,client)).status,403);
  p = await app.ok('/projects/'+p.id,'PATCH',{revision:b.revision,archived:true});
  assert.equal(count(),2);
  p = await app.ok('/projects/'+p.id,'PATCH',{revision:p.revision,archived:false});
  const saved = await app.ok('/assets/'+repo,'PATCH',{revision:1,usageChoice:{mode:'dependent',providers:[model],reason:'selected'},usagePinned:true});
  const bundle = await exportLibrary(app.store,app.catalog,'references',OWNER);
  const dst = await setup(t);
  await importLibrary(dst.store,dst.catalog,bundle,OWNER); await importLibrary(dst.store,dst.catalog,bundle,OWNER);
  const projects = await dst.ok('/projects'); assert.equal(projects.length,1); assert.equal(projects[0].assetIds.length,4);
  for (const asset of (await dst.ok('/assets?usage=dependent'))) {
    assert.equal(asset.usage.pinned,true); assert.ok(projects[0].assetIds.includes(asset.usage.providers[0].id));
    assert.equal(asset.usage.conflict,false);
  }
  assert.equal(saved.usage.ready,false);
  assert.equal((await dst.ok('/assets/'+model)).source.url,'https://huggingface.co/demo/model');
});

test('knowledge permissions narrow on additional memory tags and explicit workflow providers retain reverse reference', async (t) => {
  const app = await setup(t);
  const { assets:[doc] } = await app.ok('/assets','POST',{name:'Memo',type:'knowledge',content:'Private note'});
  const updated = await app.ok('/assets/'+doc.id,'PATCH',{revision:doc.revision,subtypeTags:['memory']});
  assert.deepEqual(updated.scopes,[]);
  const flow = await app.ok('/flows','POST',{name:'Review',nodes:[{id:'step',type:'input',config:{}}],edges:[]});
  let member = await app.ok('/assets/'+doc.id,'PATCH',{revision:updated.revision,usageChoice:{mode:'dependent',providers:['flow:'+flow.id]}});
  assert.equal(member.usage.providers[0].kind,'flow');
  await app.ok('/flows/'+flow.id+'/permissions','PATCH',{revision:flow.revision,archived:true});
  member = await app.ok('/assets/'+doc.id);
  assert.equal(member.usage.ready,false); assert.equal(member.usage.providers[0].archived,true);
});

test('an unverified outside tool stays reviewable; confirmed providers and CLI/MCP discovery survive restarting the library', async (t) => {
  const first = await setup(t);
  const create = async (fields) => (await first.ok('/assets','POST',fields)).assets[0];
  const child = await create({name:'Render guide',type:'skill',content:'---\nname: render-guide\ndescription: Prepare a job\n---\nRequires xtrender MCP for every frame.'});
  assert.equal(child.usage.mode,'unknown');
  const provider = await create({name:'Renderer service',type:'mcp',file:'mcp.json',content:'{"mcpServers":{"xtrender":{"command":"node"}}}'});
  const client = first.harnesses.issueKey(first.harnesses.save({name:'Scoped CLI'},OWNER).id);
  assert.ok(first.store.get('asset',child.id).usageEvidence.declaration);
  const project = await first.ok('/projects','POST',{url:'https://gitlab.com/example/render',assetIds:[child.id]});
  await first.close();
  const app = await setup(t,first.data);
  assert.equal((await app.ok('/projects'))[0].id,project.id);
  await writeFile(join(app.data,'.runtime.json'),JSON.stringify({url:app.url,key:app.key}));
  const env = { ...process.env, AGENTTB_CLIENT_KEY:client.key };
  const cli = await promisify(execFile)(process.execPath, [join(root,'build/cli.mjs'),'find','--usage','dependent','--type','skill',
    '--data',app.data,'--client',client.clientId,'--no-start'], {env,windowsHide:true});
  assert.deepEqual(JSON.parse(cli.stdout).items.map((r) => r.via),[[provider.id]]);
  const response = await callStdioMcp(process.execPath,[join(root,'build/mcp.mjs'),'--data',app.data,'--client',client.clientId],
    {env,cwd:app.data},'agenttb_find_assets',{usage:'independent',type:'skill'},5000);
  assert.equal(response.isError,undefined); assert.equal(JSON.parse(response.content[0].text).total,0);
  await app.ok('/assets/'+provider.id+'/text','PUT',{revision:provider.revision,path:provider.file,content:'{"mcpServers":{"changed":{}}}'});
  const current = await app.ok('/assets/'+child.id);
  assert.equal(current.usage.mode,'dependent'); assert.equal(current.usage.ready,false);
  assert.equal(current.usage.providers[0].id,provider.id);
  assert.equal((await app.call('/assets/'+child.id+'/read','POST',{},client)).status,403);
});
