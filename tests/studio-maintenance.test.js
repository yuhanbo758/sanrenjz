'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const {createStudioPlugins}=require('../app/studio-plugins');
const {createStudioService}=require('../app/studio-service');
const {checkSource}=require('../app/studio-check');
const {catalog,execute}=require('../app/studio-flows');
const {validateResult}=require('../app/workflow-protocol');
const {patchPage}=require('../app/studio-revisions');
const assets=path.resolve(__dirname,'../assets');

function fixture(t) {
    const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-revision-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const folder=path.join(root,'demo');
    fs.mkdirSync(folder);
    const file=path.join(folder,'index.html');
    fs.writeFileSync(file,'<main>旧标题</main><script>const a=1</script>');
    const item={id:'tools:demo',name:'示范',engine:'tools',main:'index.html',path:folder};
    const manager={pluginDir:root,pluginWindows:new Map(),pluginProcesses:new Map()};
    const host={list:async()=>[item]};
    const replies=[];
    const assistant={handle:async(op,r,_,prompt)=>{
        assert.equal(op,'chat');assert(prompt.includes('旧标题'));
        return {text:JSON.stringify(replies.shift())};
    }};
    const options={assets,host,manager:()=>manager,backups:path.join(root,'backups'),assistant};
    return {file,root,manager,host,item,options,replies,plugins:createStudioPlugins(options)};
}
const patch={changes:[{from:'旧标题',to:'新标题'}]};

test('原生插件局部修改、备份、回滚及并发手改保护',async t=>{
    const {file,item,plugins,replies,manager}=fixture(t);
    const before=await plugins.preview(item.id);
    const config=path.join(item.path,'config.json');
    fs.writeFileSync(config,'{}');
    replies.push(patch);
    const draft=await plugins.generate(before);
    assert.equal((await plugins.preview(item.id)).digest,before.digest);
    manager.pluginWindows.set(item.name,{});
    await assert.rejects(plugins.install(draft.token),/关闭/);
    manager.pluginWindows.clear();
    await plugins.install(draft.token);
    assert(fs.readFileSync(file,'utf8').includes('新标题'));
    assert.equal(fs.readFileSync(config,'utf8'),'{}');
    await assert.rejects(plugins.install(draft.token),/过期/);
    await plugins.restore(item.id);
    assert.equal((await plugins.preview(item.id)).digest,before.digest);
    replies.push(patch);
    const second=await plugins.generate(before);
    fs.writeFileSync(file,'手动修改');
    await assert.rejects(plugins.install(second.token),/改变/);
    await assert.rejects(plugins.restore(item.id),/改变/);
    assert.equal(fs.readFileSync(file,'utf8'),'手动修改');
});
test('自动修复只重试一次，第二次仍有错误不落盘',async t=>{
    const {plugins,replies,item}=fixture(t);
    const before=await plugins.preview(item.id);
    const invalid={changes:[{from:'const a=1',to:'const a='}]};
    replies.push(invalid,patch);
    assert.equal((await plugins.generate(before)).repaired,true);
    replies.push(invalid,invalid,patch);
    await assert.rejects(plugins.generate(before),/自动检查未通过/);
    assert.equal(replies.length,1);
    assert.equal((await plugins.preview(item.id)).digest,before.digest);
    assert.throws(()=>patchPage('aaa',[{from:'a',to:'b'}]),/唯一/);
    assert.throws(()=>patchPage('abc',[{from:'a',to:'<script>'}]));
});
test('取消发送源码不调用模型，链接入口被拒绝',async t=>{
    const {options,item,plugins,file,replies,root}=fixture(t);
    const service=createStudioService({...options,dialog:{showMessageBox:async()=>({response:0})},window:()=>null});
    replies.push(patch);
    assert((await service.handle('draft-create',await plugins.preview(item.id))).canceled);
    assert.equal(replies.length,1);
    fs.renameSync(item.path,path.join(root,'other'));
    fs.symlinkSync(path.join(root,'other'),item.path,'junction');
    await assert.rejects(plugins.preview(item.id),/变化/);
    assert(fs.existsSync(file));
});
test('禁止非本次输入路径、额外指令和异常输出',async()=>{
    const input={version:1,text:'x',files:[__filename]};
    for(const change of [{files:[__dirname]},{version:2},{cmd:'run'},{text:'x'.repeat(20001)}])
        await assert.rejects(validateResult({...input,...change},input));
    assert.deepEqual(await validateResult(input,input),{text:input.text,files:input.files});
});
test('已选 Python 语法检查不运行业务，JSON 协议按顺序传回中文及文件',{skip:!process.env.SJZ_TEST_PYTHON},async t=>{
    const {host,item,root}=fixture(t);
    host.environment={resolve:async()=>({executable:process.env.SJZ_TEST_PYTHON})};
    const source="import json,sys\nassert sys.argv[1]=='--sjz-workflow'\nd=json.load(sys.stdin)\nd['text'] += '完成'\nprint(json.dumps(d))";
    const file=path.join(root,'script.py');
    fs.writeFileSync(file,source);
    Object.assign(item,{path:file,id:'python:script.py',engine:'python',folderPath:root,_metadata:{workflow:{version:1,adapter:'json'}}});
    assert((await checkSource('python',"raise Exception('must not execute')",{host})).ok);
    assert((await checkSource('python','def test(:',{host})).error);
    const rows=catalog([item]);
    const flow={steps:[{id:'process:'+item.id},{id:'process:'+item.id}]};
    const result=await execute({host,rows,flow,assets,request:{text:'中文',paths:[__filename]},progress:()=>{},signal:new AbortController().signal});
    assert.equal(result.text,'中文完成完成');assert.deepEqual(result.files,[__filename]);
    item._metadata.workflow.version=2;
    await assert.rejects(execute({host,rows,flow,request:{},progress:()=>{},signal:new AbortController().signal}),/协议/);
});
