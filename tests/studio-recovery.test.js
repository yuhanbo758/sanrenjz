'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {createActivity}=require('../app/studio-activity');
const {createClips,kindOf,transform}=require('../app/studio-clips');
const {createStudioService}=require('../app/studio-service');
const batch=require('../app/software/sanrenjz-tools-file-batch/batch-service');
function fixture(t) {
    const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'sjz-activity-'));
    t.after(()=>{
        assert.equal(fs.realpathSync(root),root);
        assert.equal(path.dirname(root),base);
        fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
    });
    const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
    return {root,storage,backups:path.join(root,'backups')};
}
test('重启复用方案不保存材料，失败时只取剩余步骤并重新确认',async t=>{
    const f=fixture(t);
    let fail=true,calls=0,prompts=0;
    const start=()=>createStudioService({...f,window:()=>null,host:{list:()=>[]},manager:()=>null,notify(){},
        assistant:{async handle(op,r){calls++;if (fail) throw Error('临时失败');return {text:r.messages[0].content};}},
        dialog:{showMessageBox:async()=>{prompts++;return {response:1};}},exclusive:fn=>fn(new AbortController().signal)});
    let api=start();
    const run=(op,args={})=>api.handle('flow-'+op,{route:'default',...args},()=>{});
    const flow={name:'检查',steps:[{id:'trim'},{id:'ai',prompt:'整理'},{id:'sort'}]};
    await assert.rejects(run('run',{flow,text:'   私有输入   '}),/第 2 步/);
    const record=(await run('history')).items[0];
    assert.equal(record.done,1);assert(record.retry);assert.equal(record.state,'失败');
    const remaining=await run('history-retry',{id:record.id});
    assert.equal(remaining.text,'私有输入');assert.deepEqual(remaining.flow.steps,flow.steps.slice(1));
    fail=false;await run('run',remaining);assert.equal(calls,2);assert.equal(prompts,2);
    api.close();api=start();
    assert(!(await run('history')).items[1].retry);
    assert.deepEqual((await run('history-use',{id:record.id})).flow,flow);
    const stored=fs.readFileSync(path.join(f.root,'studio-runs.sjz'),'utf8');
    assert(!stored.includes('私有输入')&&!stored.includes('临时失败'));
    await run('history-delete',{id:record.id});
    assert.equal((await run('history')).items.length,1);
    await run('history-clear');assert.deepEqual((await run('history')).items,[]);api.close();
});
test('损坏记录保留原件，失败后输入文件发生变化不可继续',async t=>{
    const f=fixture(t),activity=createActivity(f);
    const target=path.join(f.root,'studio-runs.sjz'),file=path.join(f.root,'材料.txt');
    fs.writeFileSync(target,'异常');fs.writeFileSync(file,'原件');
    const task={signal:new AbortController().signal,paths:[file],flow:{name:'副本',steps:[{id:'copy'}]},labels:['另存']};
    await assert.rejects(activity.run(task,async step=>{step(0,'',[file]);throw Error('测试');}));
    const data=await activity.handle('flow-history',{});
    assert(data.warning);assert.equal(fs.readFileSync(target,'utf8'),'异常');
    fs.appendFileSync(file,'changed');
    await assert.rejects(activity.handle('flow-history-retry',{id:data.items[0].id}),/变化/);
    activity.close();
});
test('历史容量有限，用户取消后不记录重试输入',async t=>{
    const f=fixture(t),activity=createActivity(f);
    for(let i=0;i<31;i++){
        const control=new AbortController();
        const task={signal:control.signal,paths:[],flow:{name:'批次'+i,steps:[{id:'trim'}]},labels:['整理']};
        if(i===30) {
            await assert.rejects(activity.run(task,async step=>{step(0,'材料',[]);control.abort();throw Error('停止');}));
        } else await activity.run(task,async()=>true);
    }
    const data=await activity.handle('flow-history',{});
    assert.equal(data.items.length,30);assert.equal(data.items[0].state,'已停止');assert(!data.items[0].retry);
    activity.close();
});
test('剪贴板默认不读取，跳过旧内容和隐私标记，去重、限量、清空和图片另存',async t=>{
    const {root}=fixture(t);
    let text='旧内容',reads=0,formats=[];
    const clips=createClips({availableFormats:()=>formats,readText(){reads++;return text;},readImage:()=>({
        isEmpty:()=>false,getSize:()=>({width:30,height:20}),resize:()=>({toDataURL:()=>''}),toPNG:()=>Buffer.from('fixture')
    })},async()=>root);
    const run=(op,args={})=>clips.handle('flow-clip-'+op,args);
    await run('list');assert.equal(reads,0);
    await run('capture',{mode:'prime'});await run('capture',{mode:'poll'});
    assert.equal((await run('list')).items.length,0);
    text='验证码：123456';await assert.rejects(run('capture'),/密码|验证码/);
    formats=['org.nspasteboard.ConcealedType'];await assert.rejects(run('capture'),/隐私/);
    formats=[];
    for(let i=0;i<23;i++){text='链接'+i;await run('capture');}
    await run('capture');const {items}=await run('list');assert.equal(items.length,20);
    assert.equal((await run('use',items[0])).text,'链接22');
    await run('delete',items[0]);await assert.rejects(run('use',items[0]),/移除/);
    text='';const img=(await run('capture')).items[0];
    assert.equal(img.kind,'图片');assert.equal(fs.readdirSync(root).length,0);
    assert.equal(fs.readFileSync((await run('use',img)).paths[0],'utf8'),'fixture');
    assert.equal((await run('clear')).items.length,0);
});
test('分类并本地处理 JSON、表格、代码与网址，保留长整数和字符串转义',()=>{
    const json=String.raw`{"id":9007199254740993,"s":"a\"{x}","list":[true,false,null]}`;
    assert.equal(kindOf(json),'JSON');
    const formatted=transform('json-pretty',json);
    assert.deepEqual(JSON.parse(formatted),JSON.parse(json));
    assert(formatted.includes('9007199254740993'));
    assert.equal(kindOf('const a=0;'),'代码');
    assert.equal(kindOf('https://example.org'),'网址');
    assert.equal(transform('links','https://example.org https://example.org'),'https://example.org');
    const tsv='城市\t编号\n南京\t=TEST';
    assert.equal(kindOf(tsv),'表格');
    assert.match(transform('tsv-csv',tsv),/南京,'=TEST/);
});
test('撤销保留原名占用文件、拒绝在改动后的文件上执行整批恢复',t=>{
    const {root}=fixture(t);
    const files=['a.txt','b.txt'].map(n=>path.join(root,n));
    files.forEach(f=>fs.writeFileSync(f,'原件'));
    const plan=batch.planRename(files,{prefix:'新-'}),record=batch.receipt(plan);
    batch.executeRename(plan);
    fs.writeFileSync(files[0],'另一个文件');
    assert.throws(()=>batch.executeRename(batch.reversePlan(record)),/冲突/);
    assert.equal(fs.readFileSync(files[0],'utf8'),'另一个文件');
    assert(plan.every(r=>fs.existsSync(r.to)));
    fs.renameSync(files[0],files[0]+'.kept');
    assert.equal(batch.executeRename(batch.reversePlan(record)),2);
    assert(files.every(f=>fs.readFileSync(f,'utf8')==='原件'));
    const next=batch.receipt(plan);batch.executeRename(plan);
    fs.appendFileSync(plan[0].to,'更新');
    assert.throws(()=>batch.reversePlan(next),/变化/);assert(plan.every(r=>fs.existsSync(r.to)));
});
