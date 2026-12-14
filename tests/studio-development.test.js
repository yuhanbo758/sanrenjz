'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const {createHash}=require('crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
const {createRevisions}=require('../app/studio-revisions');
const {createStudioPlugins}=require('../app/studio-plugins');
const {createEnvironmentService}=require('../app/studio-environment-service');
const env=require('../app/studio-environments');
const deps=require('../app/plugin-dependencies');
const assets=path.resolve(__dirname,'../assets');

function fixture(t) {
    const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-plugin-dev-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
    const folder=path.join(root,'demo');
    fs.mkdirSync(folder);
    const item={id:'tools:demo',engine:'tools',name:'例子',path:folder,main:'index.html'};
    const file=path.join(folder,item.main);
    fs.writeFileSync(file,'<main>原文</main>');
    const host={list:async()=>[item],python:{userData:root,running:new Map(),pending:new Set()}};
    const manager=()=>({pluginDir:root,pluginWindows:new Map(),pluginProcesses:new Map()});
    const backups=path.join(root,'backups');
    return {host,manager,backups,item,root,file,assets};
}
test('开发多轮只续接同一目标和模型，取消后草稿失效',async t=>{
    const options=fixture(t);
    const prompts=[];
    const assistant={handle:async(_op,_r,_progress,prompt)=>{
        prompts.push(prompt);
        return {text:JSON.stringify({name:'例子',keywords:[],description:'例子',source:'<main>'+prompts.length+'</main>'})};
    }};
    const p=createStudioPlugins({...options,assistant});
    const ask={kind:'tools',engine:'codex',route:'default',messages:[{role:'user',content:'用中文'}]};
    const a=await p.generate(ask);
    const next={...ask,previousToken:a.token,messages:[{role:'user',content:'配色'}]};
    const b=await p.generate(next);
    assert.equal(b.round,2);
    assert.match(prompts[1],/用中文/);assert.match(prompts[1],/<main>1/);
    for (const override of [{kind:'rust'},{route:'changed'},{engine:'opencode'}])
        await assert.rejects(p.generate({...next,...override}),/过期/);
    p.clear();await assert.rejects(p.generate(next),/过期/);
    assert.equal(prompts.length,2);
});
test('20 个入口快照按摘要去重，任意还原可撤销，拒绝过期对比与损坏文件',async t=>{
    const options=fixture(t);
    const r=createRevisions(options),id=options.item.id;
    for(let i=0;i<23;i++) await r.replace(id,(await r.read(id)).digest,'<main>'+i+'</main>');
    const h=await r.history(id);
    assert.equal(h.versions.length,20);
    const key=h.versions[15].key;
    const diff=await r.history(id,key);
    assert.equal(diff.source,'<main>6</main>');
    await r.restore(id,key,h.digest);
    assert.equal((await r.read(id)).digest,key);
    await assert.rejects(r.restore(id,h.versions[4].key,h.digest),/改变/);
    await r.restore(id);
    assert.equal((await r.read(id)).digest,h.digest);
    const record=path.join(options.backups,hash(id)+'.json');
    const saved=JSON.parse(fs.readFileSync(record));
    saved.versions[0].raw='错误';
    fs.writeFileSync(record,JSON.stringify(saved));
    await assert.rejects(r.restore(id),/校验失败/);
    assert.equal((await r.read(id)).digest,h.digest);
});
test('旧版单步撤销记录可无损升级',async t=>{
    const options=fixture(t),id=options.item.id;
    const r=createRevisions(options);
    fs.mkdirSync(options.backups);
    const raw='更早的版本';
    fs.writeFileSync(path.join(options.backups,hash(id)+'.json'),JSON.stringify({id,raw,before:hash(raw),after:(await r.read(id)).digest}));
    await r.restore(id);assert.equal((await r.read(id)).raw,raw);
    assert.equal((await r.history(id)).versions.length,2);
});
test('依赖规格拒绝外部源、重复定义、参数和清单注入',()=>{
    for (const spec of ['--index-url example','-r file','https://test/x.whl','foo\nFoo','a.b\na-b','abc; print()'])
        assert.throws(()=>deps.packages('python',spec));
    for (const spec of ['abc','foo=1"\n[build]','x=3.5.7.9','x=1\nx=2'])
        assert.throws(()=>deps.packages('rust',spec));
    assert.deepEqual(deps.packages('python','six==1.17.0 # demo\npillow>=10'),['six==1.17.0','pillow>=10']);
    assert.deepEqual(deps.packages('rust','itoa=1.0.15'),['itoa=1.0.15']);
});
test('独立环境按 ID 隔离，不允许解释器静默切换，失败保留旧环境',async t=>{
    const {host,root}=fixture(t);
    const id='python:a/main.py',other='python:b/main.py',dir=env.rootFor(root);
    const base={executable:process.execPath,version:'3.12'};
    host.python.environment={resolve:async()=>base};
    const record={id,key:'a'.repeat(24),base:'other',list:[]};
    env.activate(env.store(dir,id),record);
    assert.equal(await deps.resolvePython(host.python,other),base);
    await assert.rejects(deps.resolvePython(host.python,id),/变更/);
    await assert.rejects(deps.setup({root:dir,id,kind:'python',base:{executable:path.join(root,'missing')},list:[],
        signal:new AbortController().signal,progress(){},idle(){}}));
    assert.deepEqual(env.read(env.store(dir,id)),record);
});
test('未确认时不安装、不重建、不停用环境',async t=>{
    const f=fixture(t);
    f.item.studioKind='rust';
    const root=env.rootFor(f.root),id=f.item.id;
    const s=createEnvironmentService({...f,pick:async()=>f.root,confirm:async()=>false});
    assert((await s.handle('draft-env-install',{})).canceled);
    assert(!fs.existsSync(root));
    env.activate(env.store(root,id),{id,key:'b'.repeat(24),list:['itoa=1']});
    assert((await s.handle('draft-env-reset',{id})).canceled);
    assert.deepEqual(deps.current(root,id).list,['itoa=1']);
});
