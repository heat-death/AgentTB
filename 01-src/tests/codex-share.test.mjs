import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { digest } from '../server/files.mjs';

async function fixture(t) {
  const root = resolve('../02-产物/23-构建与归档','codex-share-fixtures');
  await mkdir(root,{ recursive:true });
  const base = await mkdtemp(join(await realpath(root),'case-'));
  const data = join(base,'Library'), home = join(base,'home');
  await mkdir(home);
  let version = 'a'.repeat(40);
  const content = (value) => Buffer.from('---\nname: agenttb-shared-test\ndescription: A harmless verification fixture.\n---\n\n' + value + '\n');
  const github = { async resolve(){ return { version }; }, async download(_source, next) {
    const main = content(next[0]);
    return { files:[['SKILL.md',main],['references/example.txt',Buffer.from(next[0])]], checksum:digest(main) };
  }};
  const app = await createApp({data,github,publicRoot:resolve('../02-产物/23-构建与归档/build/public'),seed:false,background:false,native:{home}});
  const address = await app.listen();
  t.after(()=>app.close());
  const request = async(path,method='GET',body) => {
    const response = await fetch(address+'/api'+path,{method,headers:{
      Authorization:'Bearer '+app.key,...(body===undefined?{}:{'Content-Type':'application/json'})
    },body:body===undefined?undefined:JSON.stringify(body)});
    return { status:response.status, body:await response.json() };
  };
  return { ...app,base,data,home,request,content, advance(){version='b'.repeat(40);} };
}

test('Codex uses one file identity across version updates, local edits, rollback and scope changes',async(t)=>{
  const app=await fixture(t);
  const project=join(app.base,'workspace');
  await mkdir(project);
  const imported=await app.request('/import/github','POST',{url:'https://github.com/test/skill',type:'skill'});
  assert.equal(imported.status,200);
  const asset=imported.body.assets[0];
  const url='/assets/'+asset.id;
  const path=url+'/codex-share';
  const source='/sources/'+asset.packageId;
  const linked=await app.request(path,'POST',{project});
  assert.equal(linked.status,200,JSON.stringify(linked.body));
  const hook=linked.body.destination;
  const before=await readlink(hook);
  const icon=join(hook,'SKILL.md');
  const helper=async(key)=>{
    const item=app.catalog.asset(asset.id,{role:'owner'});
    const original=(await app.catalog.referenceFile(item,key)).path;
    const a=await stat(original,{bigint:true});
    const b=await stat(join(hook,key),{bigint:true});
    assert.equal(a.dev,b.dev);
    assert.equal(a.ino,b.ino);
    assert.ok(a.nlink>=2n);
  };
  await helper('SKILL.md');
  assert.match(await readFile(icon,'utf8'),/\na\n/);
  app.advance();
  const updated=await app.request(source+'/latest','POST',{});
  assert.equal(updated.status,200,JSON.stringify(updated.body));
  assert.equal(await readlink(hook),before);
  assert.match(await readFile(icon,'utf8'),/\nb\n/);
  await helper('references/example.txt');
  let current=(await app.request(url)).body;
  const edited=await app.request(url+'/text','PUT',{revision:current.revision,path:'references/example.txt',content:'本地修改'});
  assert.equal(edited.status,200);
  assert.equal(await readFile(join(hook,'references/example.txt'),'utf8'),'本地修改');
  await helper('references/example.txt');
  assert.equal((await app.request(source+'/rollback','POST',{snapshot:imported.body.source.versions[0].id})).status,200);
  assert.match(await readFile(icon,'utf8'),/\na\n/);
  current=(await app.request(url)).body;
  assert.equal((await app.request(url,'PATCH',{revision:current.revision,scopes:[]})).status,200);
  assert.equal((await app.request(path)).body.status,'paused');
  await assert.rejects(readFile(icon),{code:'ENOENT'});
  assert.equal((await app.request(path,'DELETE')).status,200);
  await assert.rejects(lstat(hook),{code:'ENOENT'});
  assert.match((await app.request(url+'/text')).body.content,/\na\n/);
});

test('Codex sharing preserves an existing skill even when its folder name differs',async(t)=>{
  const app=await fixture(t);
  const skills=join(app.home,'.agents','skills','custom-folder');
  await mkdir(skills,{recursive:true});
  await writeFile(join(skills,'SKILL.md'),app.content('用户原件'));
  const asset=(await app.request('/assets','POST',{name:'共享冲突',type:'skill',content:app.content('AgentTB').toString()})).body.assets[0];
  const response=await app.request('/assets/'+asset.id+'/codex-share','POST',{});
  assert.equal(response.status,409);
  assert.equal(response.body.code,'share_conflict');
  assert.match(await readFile(join(skills,'SKILL.md'),'utf8'),/用户原件/);
});
