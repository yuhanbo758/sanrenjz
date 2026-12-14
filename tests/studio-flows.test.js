const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const os=require('os');
const {catalog,normalize,execute,createTriggers,recommend}=require('../app/studio-flows');
const {createStudioPlugins,validate,readObject}=require('../app/studio-plugins');
const {createStudioService}=require('../app/studio-service');
const assets=path.resolve(__dirname,'../assets');
const icons=path.resolve(__dirname,'../build');
function temp(t){
    const parent=fs.realpathSync(os.tmpdir());
    const root=fs.mkdtempSync(path.join(parent,'sjz-flows-'));
    t.after(()=>{assert.equal(path.dirname(fs.realpathSync(root)),parent);fs.rmSync(root,{recursive:true,force:true});});
    return root;
}
const demo={name:'测试工具',description:'本地测试',keywords:['示例'],source:'<main>demo</main>'};
const python={name:'分析',id:'python:demo/main.py',engine:'python',_metadata:{fileInput:{extensions:['txt']}}};
const tool={name:'图表',id:'tools:chart',engine:'tools'};
const rows=catalog([python,tool,{name:'隐藏',hidden:true}]);
const sleep=n=>new Promise(resolve=>setTimeout(resolve,n));
async function until(check,timeout=6000) {
    const end=Date.now()+timeout;
    while (!check() && Date.now()<end) await sleep(50);
    assert(check());
}
test('生成格式和固定入口校验，拒绝路径、远程调用及动态代码',()=>{
    for (const data of [{file:'other'}, {name:'../test'}, {keywords:['<img>']},{source:'<html><script>fetch(url)</script>'}])
        assert.throws(()=>validate('tools',{...demo,...data}));
    assert.throws(()=>validate('python',{...demo,source:'import tkinter, subprocess\ntkinter.Tk().mainloop()'}));
    assert.throws(()=>readObject('{"error":"拒绝"}'),/拒绝/);
    assert.deepEqual(readObject('\x60\x60\x60json\n{}\n\x60\x60\x60'),{});
});
test('两种内置技能复用 CLI，草稿只能安装一次，冲突不替换',async()=>{
    const items=[];
    const host={list:()=>items,importMarketRoot(folder,meta,overwrite){
        assert.equal(overwrite,false);
        const py=meta.engine==='python';
        assert(fs.existsSync(path.join(folder,py?'main.py':'index.html')));
        if (!py) assert.match(fs.readFileSync(path.join(folder,'index.html'),'utf8'),/sandbox="allow-scripts"/);
        items.push({id:meta.entryId,engine:meta.engine,name:demo.name,path:folder});
    }};
    const assistant={handle:async(op,r,_,instruction)=>{
        assert.match(instruction,/三人聚智/);assert.equal(op,'chat');
        assert.equal(r.engine,'opencode');
        return {text:JSON.stringify({...demo,source:instruction.includes('Tkinter')?'import tkinter\ntkinter.Tk().mainloop()':demo.source})};
    }};
    const p=createStudioPlugins({host,assistant,assets,icons});
    for (const kind of ['tools','python']) {
        const request={kind,engine:'opencode'};
        const draft=await p.generate(request);
        assert.equal(items.length,kind==='tools'?0:1);
        assert((await p.install(draft.token)).id.startsWith(kind+':studio-'));
        await assert.rejects(p.install(draft.token),/过期/);
        await assert.rejects(p.install((await p.generate(request)).token),/同名/);
    }
    await assert.rejects(p.generate({kind:'../'}));
});
test('AI 仅看到操作名，拒绝未知步骤，忽略额外脚本、凭据和路径',async()=>{
    const r=await recommend({},rows,{handle:(op,request,_,prompt)=>{
        assert(!prompt.includes('main.py') && !prompt.includes('隐藏'));
        return {text:JSON.stringify({name:'测试',steps:[{index:0,id:'other',script:'danger'}]})};
    }});
    assert.deepEqual(r.steps,[{id:'trim'}]);
    await assert.rejects(recommend({},rows,{handle:()=>({text:'{"name":"test","steps":[{"index":-1}]}'})}));
    assert.throws(()=>normalize({name:'测试',steps:[{id:'python:not-installed'}]},rows));
    assert.throws(()=>normalize({name:'测试',steps:Array(17).fill({id:'trim'})},rows));
});
test('工作流串联去空行、AI、另存 TXT、Python 文件入口和效率工具，失败即停止',async t=>{
    const parent=temp(t);
    const flow=normalize({name:'测试',steps:[{id:'trim'},{id:'ai',prompt:'概括'},{id:'save-text'},{id:'send:'+python.id},{id:tool.id}]},rows);
    let calls=[];
    const options={parent,flow,rows,signal:new AbortController().signal,request:{text:' 文字 \n ',engine:'codex',route:'default'},progress:()=>{},
        host:{run:id=>{calls.push(id);return {success:true};},python:{runWithFiles(id,files){
            calls.push(id);assert.equal(fs.readFileSync(files[0],'utf8'),'完成');return {success:true};
        }}},assistant:{handle:(op,r)=>{assert.equal(r.messages[0].content,'概括\n\n文字');return {text:'完成'};}}};
    assert.equal((await execute(options)).text,'完成');assert.deepEqual(calls,[python.id,tool.id]);
    options.host.python.runWithFiles=()=>({requiresDependencies:true});
    await assert.rejects(execute(options),/依赖/);
    assert.equal(calls.length,2);
});
test('模板分享只导出允许的字段，导入不执行，定时拒绝自动调用模型',async t=>{
    const file=path.join(temp(t),'template.json');
    const dialog={showSaveDialog:async()=>({filePath:file}),showOpenDialog:async()=>({filePaths:[file]})};
    const service=createStudioService({dialog,host:{list:()=>[tool]},window:()=>null,notify:()=>{}});
    const flow={name:'清理',steps:[{id:'trim',path:__filename}],auto:true};
    await service.handle('flow-export',{flow});
    assert.deepEqual((await service.handle('flow-import',{})).flow,{name:'清理',steps:[{id:'trim'}]});
    await assert.rejects(service.handle('flow-export',{flow}),/未被占用/);
    await assert.rejects(service.handle('flow-schedule',{flow:{name:'聊天',steps:[{id:'ai',prompt:'写诗'}]},auto:true}),/仅支持/);
    service.close();
});
test('目录监听跳过旧文件、去重并顺序处理新增文件，停止后无任务',async t=>{
    const folder=temp(t);
    fs.writeFileSync(path.join(folder,'old'),'old');
    const jobs=createTriggers(()=>{});t.after(()=>jobs.close());
    let seen=[],running=0;
    const {id}=jobs.add({folder,flow:{name:'监听'},automatic:async files=>{
        assert.equal(++running,1);await sleep(100);seen.push(path.basename(files[0]));running--;return '完成';
    }});
    for(const name of ['a','b','old'])fs.writeFileSync(path.join(folder,name),name);
    await until(()=>seen.length===2);
    assert.deepEqual(seen.sort(),['a','b']);
    jobs.remove(id);assert.deepEqual(jobs.list(),[]);
});
test('每日触发保留待办，领取后只能手动执行',async t=>{
    const jobs=createTriggers(()=>{},()=>new Date(2026,11,14,8,5));t.after(()=>jobs.close());
    assert.throws(()=>jobs.add({flow:{name:'测试'},time:'25:00'}));
    const {id}=jobs.add({flow:{name:'测试'},time:'08:05',paths:[]});
    await until(()=>jobs.list()[0]?.count===1,7500);
    assert.deepEqual(jobs.take(id).paths,[]);
    assert.throws(()=>jobs.take(id));
});
test('本机 Rust 编译、命中缓存及修改后重新核对',{skip:process.env.SJZ_RUST_TEST!=='1'},async t=>{
    const dir=temp(t), source='fn main(){println!("OK");}';
    const runner=path.join(dir,'preload.js');
    fs.copyFileSync(path.join(assets,'rust/preload.js'),runner);
    fs.writeFileSync(path.join(dir,'main.rs'),source);
    const {run}=require(runner);
    let log=[];
    const start=()=>run(source,'',new AbortController().signal,s=>log.push(s));
    assert.equal((await start()).trim(),'OK');assert.equal((await start()).trim(),'OK');
    assert.equal(log.filter(s=>s.includes('编译')).length,1);
    fs.appendFileSync(path.join(dir,'main.rs'),' ');
    await assert.rejects(start(),/已变化/);
});

test('自动处理需显式确认，目录中的原文件保留，新增文件写入新副本',async t=>{
    const parent=temp(t),folder=path.join(parent,'in');
    fs.mkdirSync(folder);
    let allow=false;
    const service=createStudioService({host:{list:()=>[]},manager:()=>null,window:()=>null,notify:()=>{},
        exclusive:action=>action(new AbortController().signal),
        dialog:{showMessageBox:async()=>({response:Number(allow)}),showOpenDialog:async(_,opts)=>({filePaths:[opts.properties.includes('createDirectory')?parent:folder]})}});
    t.after(()=>service.close());
    const options={flow:{name:'副本',steps:[{id:'copy'}]},watch:true,auto:true};
    assert((await service.handle('flow-schedule',options)).canceled);
    assert.equal((await service.handle('flow-list',{})).jobs.length,0);
    allow=true;
    const {id}=await service.handle('flow-schedule',options);
    const source=path.join(folder,'新文件.txt');
    fs.writeFileSync(source,'内容');
    const dest=()=>fs.readdirSync(parent).find(s=>s.startsWith('三人聚智-副本-'));
    await until(()=>dest()&&fs.existsSync(path.join(parent,dest(),'001-新文件.txt')));
    assert.equal(fs.readFileSync(path.join(parent,dest(),'001-新文件.txt'),'utf8'),'内容');
    assert.equal(fs.readFileSync(source,'utf8'),'内容');
    await service.handle('flow-remove',{id});
});
