import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { exportLibrary, importLibrary } from '../server/bundle.mjs';
import { compactDiscovery } from '../server/discovery.mjs';
import { OWNER } from '../server/seed.mjs';
import { insertStep } from '../shared/steps.mjs';
import { callStdioMcp } from '../server/protocol.mjs';

async function fixture(t) {
  const base = resolve('../02-产物/23-构建与归档','v03','workbench-fixtures');
  await mkdir(base,{ recursive:true });
  const data = await mkdtemp(join(base,'agenttb-'));
  const locations = { node:process.execPath,bridge:resolve('../02-产物/23-构建与归档/build','mcp.mjs') };
  const app = await createApp({ data, locations, publicRoot:resolve('../02-产物/23-构建与归档/build','public'), seed:false, background:false });
  const url = await app.listen();
  await writeFile(join(data,'.runtime.json'),JSON.stringify({ url,key:app.key }));
  t.after(()=>app.close());
  return { ...app, data, url, locations };
}

function input(id,value) { return { id,type:'input',title:'输入',position:{x:0,y:0},config:{value} }; }
function output(id,value) { return { id,type:'output',title:'输出',position:{x:200,y:0},config:{value} }; }
function connect(source,target){ return { id:source+'_'+target,source,target }; }

test('Workflow composes and executes a Tools Use Flow, and both kinds survive portable migration',async (t)=>{
  const app=await fixture(t);
  const child=app.flows.save({name:'提取本金', nodes:[input('record',{amount:0}),output('money','{{nodes.record.amount}}')],
    edges:[connect('record','money')]},OWNER);
  assert.equal(child.kind,'tools');
  const flow=app.flows.save(insertStep({name:'金额工作流',kind:'workflow', nodes:[
    input('source',{amount:62}),output('result','{{previous}}')],edges:[connect('source','result')]},
    {type:'flow',source:'source',flow:child,id:'stage'}),OWNER);
  assert.equal(flow.kind,'workflow');
  const run=app.flows.start(flow.id,{},OWNER);
  const result=await app.flows.wait(run.id,OWNER);
  assert.equal(result.status,'success');
  assert.equal(result.kind,'workflow');
  assert.equal(result.outputs.result.money,62);
  const nested=app.flows.listRuns(OWNER).find((item)=>item.parentId===run.id);
  assert.equal(nested.kind,'tools');
  assert.equal(nested.flowId,child.id);
  const bundle=await exportLibrary(app.store,app.catalog,'full',OWNER);
  const receiver=await fixture(t);
  await importLibrary(receiver.store,receiver.catalog,bundle,OWNER);
  const reloaded=receiver.flows.get(flow.id,OWNER);
  assert.equal(reloaded.kind,'workflow');
  assert.equal(reloaded.nodes.find((item)=>item.id==='stage').config.flowId,child.id);
});

test('compact discovery pages complete authorized results through HTTP, CLI and MCP',async (t)=>{
  const app=await fixture(t);
  const privateMemory=(await app.catalog.create({type:'knowledge',subtype:'memory',name:'私有分镜记忆',content:'创作记录'},OWNER)).assets[0];
  assert.deepEqual(privateMemory.scopes,[]);
  const shot=(await app.catalog.create({type:'skill',name:'分镜策划',description:'视频制作和镜头设计',purposes:['video']},OWNER)).assets[0];
  const second=(await app.catalog.create({type:'template',name:'分镜模板',description:'视频分镜与字幕'},OWNER)).assets[0];
  const profile=app.harnesses.save({name:'Discovery fixture'},OWNER);
  const credential=app.harnesses.issueKey(profile.id);
  const actor=app.harnesses.actor(profile.id,credential.key);
  const all=compactDiscovery(app.catalog,new URLSearchParams({q:'分镜'}),actor);
  assert.equal(all.total,2);
  assert.deepEqual(new Set(all.items.map((item)=>item.id)),new Set([shot.id,second.id]));
  const first=compactDiscovery(app.catalog,new URLSearchParams({q:'分镜',limit:'1'}),actor);
  assert.equal(first.nextOffset,1);
  const response=await fetch(app.url+'/api/discover?type=skill&q=分镜',{
    headers:{Authorization:'Bearer '+credential.key,'X-AgentTB-Client':profile.id}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).items[0].id,shot.id);
  const cli=await promisify(execFile)(process.execPath,[resolve('../02-产物/23-构建与归档/build','cli.mjs'),'find','分镜','--data',app.data,
    '--client',profile.id,'--key',credential.key,'--limit','1'],{windowsHide:true});
  assert.equal(JSON.parse(cli.stdout).nextOffset,1);
  const mcp=await callStdioMcp(process.execPath,[app.locations.bridge,'--data',app.data,'--client',profile.id,'--key',credential.key],
    {},'agenttb_find_assets',{q:'分镜',limit:1,offset:1},8000);
  assert.ok(!mcp.isError);
  assert.equal(JSON.parse(mcp.content[0].text).total,2);
  assert.ok(!mcp.structuredContent,'Compact results must not repeat the payload');
});

test('converting a general note to memory narrows its default grant',async(t)=>{
  const app=await fixture(t);
  const original=(await app.catalog.create({type:'knowledge',name:'我的记录',content:'待整理'},OWNER)).assets[0];
  const memory=app.catalog.update(original.id,{revision:original.revision,subtype:'memory',scopes:null},OWNER);
  assert.equal(memory.subtype,'memory');
  assert.deepEqual(memory.scopes,[]);
  const bundle=await exportLibrary(app.store,app.catalog,'full',OWNER);
  const receiver=await fixture(t);
  await importLibrary(receiver.store,receiver.catalog,bundle,OWNER);
  const restored=receiver.catalog.asset(original.id,OWNER);
  assert.equal(restored.subtype,'memory');
  assert.deepEqual(restored.scopes,[]);
});
