'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {plan}=require('../app/studio-design');
const {createRepair}=require('../app/studio-repair');
const {createStudioPlugins}=require('../app/studio-plugins');
const path=require('node:path');
const common={engine:'codex',route:'default'};
const options={...common,goal:'转大写',kind:'tools'};
const layout={name:'转换',color:'teal',rows:['input','run','output'].map(type=>({type,label:type}))};

test('设计阶段限定平台、组件与默认样例，取消不调用模型，忽略模型提供的代码',async()=>{
    let calls=0,reply={...layout,kind:'python',source:'unused',cases:[{input:'a',expected:'A'}]};
    const ai={handle:async(op,r)=>{
        calls++;
        assert.deepEqual(JSON.parse(r.messages[0].content),{kind:'tools',goal:'转大写'});
        return {text:JSON.stringify(reply)};
    }};
    assert((await plan(options,ai,()=>false)).canceled);
    await assert.rejects(plan({...options,kind:'rust'},ai,()=>true));
    assert.equal(calls,0);
    const {design}=await plan({...options,files:['unused']},ai,()=>true);
    assert.equal(design.kind,'tools');
    assert.equal(design.cases,'"a" => "A"');
    assert.equal(design.source,undefined);
    reply={...layout,rows:[...layout.rows,{type:'script',label:'test'}]};
    await assert.rejects(plan(options,ai,()=>true),/组件/);
    reply={...layout,cases:[{input:'a',expected:4}]};
    await assert.rejects(plan(options,ai,()=>true),/用例/);
});
async function setup(replies,pass=Infinity) {
    const calls=[],checks=[];
    const assistant={stop(){},handle:async(_,r)=>{
        calls.push(JSON.parse(r.messages[0].content));
        return {text:JSON.stringify(replies.shift())};
    }};
    const plugins=createStudioPlugins({host:{},manager:()=>null,assistant});
    const d=await plugins.design({...common,design:{...layout,kind:'tools'},behavior:'copy'});
    const args={...common,token:d.token,limit:2,cases:'a => A'};
    const repair=createRepair({plugins,assistant,confirm:()=>true,exclusive:fn=>fn(new AbortController().signal),
        run:async({draft,tests})=>{
            checks.push(draft);
            assert.deepEqual(tests,[{text:'a',expected:'A'}]);
            const ok=checks.length>=pass;
            return {ok,results:[{ok,actual:ok?'A':'a',error:ok?'':'不一致'}]};
        }});
    return {repair,plugins,d,args,calls,checks};
}
test('复测通过不调模型，不接受跨模型、无限重试和无断言样例',async()=>{
    const {repair,args,calls}=await setup([],1);
    for (const bad of [{route:'different'},{limit:4},{limit:0},{cases:'a'},{cases:''}])
        await assert.rejects(repair.start({...args,...bad}));
    assert((await repair.start(args)).report.ok);
    assert.equal(calls.length,0);
});
test('拒绝新模块及错误代码，次数耗尽保留原始测试结果和草稿',async()=>{
    const {repair,args,calls,plugins,d,checks}=await setup([{files:[{name:'bad.js',source:'test'}]},{source:'<main></main><script>let =</script>'}]);
    const result=await repair.start(args);
    assert.equal(calls.length,2);
    assert.equal(checks.length,1);
    assert.match(calls[1].problem,/已有模块/);
    assert.equal(result.draft,undefined);
    assert.equal(result.report.ok,false);
    assert.equal(plugins.draft(d.token).source,d.source);
});
test('失败后采用下一版继续修复，全部通过才创建一个新稿，不接受模型修改预期',async()=>{
    const {repair,args,checks,d,plugins,calls}=await setup([{source:'<main>一</main>',cases:'a => a'},{source:'<main>二</main>'}],3);
    const result=await repair.start(args);
    assert.equal(result.draft.round,2);
    assert.equal(result.draft.source,'<main>二</main>');
    assert.equal(checks.length,3);
    assert.equal(calls[1].problem[0].actual,'a');
    assert.equal(plugins.draft(d.token).source,d.source);
});
test('本机程序每轮审阅，过期回执无法放行，停止任务不会运行候选稿',async()=>{
    const base={kind:'python',source:'def sjz_transform(text): return text',files:[],context:common};
    let runs=0,asked=0;
    const plugins={stop(){},draft:()=>base,modify:async r=>({draft:{...base,source:r.source,check:{ok:true}}})};
    const repair=createRepair({plugins,confirm:()=>true,exclusive:fn=>fn(new AbortController().signal),
        assistant:{stop(){},handle:async()=>({text:JSON.stringify({source:'def sjz_transform(text): return text.upper()'})})},
        run:async()=>{runs++;return {ok:false,results:[{ok:false}]};}});
    const result=await repair.start({...common,cases:'a => A',limit:2},msg=>{
        if (!msg.id) return;
        asked++;
        assert.throws(()=>repair.respond({id:'wrong',ok:true}));
        if (!msg.round) repair.respond({id:msg.id,ok:true});
        else repair.stop();
    });
    assert(result.canceled);
    assert.equal(runs,1);
    assert.equal(asked,2);
});

for (const kind of ['python','rust']) {
    test(kind+' 在审阅前不执行，逐次确认后用真实运行时复测', {skip:kind==='python'?!process.env.SJZ_TEST_PYTHON:!process.env.SJZ_RUST_TEST},async()=>{
        const host={environment:{resolve:async()=>({executable:process.env.SJZ_TEST_PYTHON})}};
        const assets=path.resolve('assets');
        const plugins=createStudioPlugins({host,assets,manager:()=>null});
        const d=await plugins.design({...common,template:kind==='python'?'pycount':'rustcount'});
        const assistant={handle:async()=>({text:JSON.stringify(kind==='python'?
            {files:[{name:'logic.py',source:'def transform(text, options):\n    return text.upper()'}]}:
            {source:d.source.replace('text.chars().count()','text.to_uppercase()')})})};
        const repair=createRepair({plugins,assistant,host,assets,confirm:()=>true,exclusive:fn=>fn(new AbortController().signal)});
        const request={...common,token:d.token,cases:'a文 => A文',limit:1};
        let runs=0;
        const canceled=await repair.start(request,msg=>{
            if (msg.id) repair.respond({id:msg.id,ok:false});
            else if (msg.includes('正在测试')) runs++;
        });
        assert(canceled.canceled);
        assert.equal(runs,0);
        const approvals=[];
        const result=await repair.start(request,msg=>{
            if (!msg.id) return;
            assert(msg.source);
            approvals.push(msg.round);
            repair.respond({id:msg.id,ok:true});
        });
        assert.deepEqual(approvals,[0,1]);
        assert.equal(result.draft.round,2);
        assert.equal(result.report.results[0].actual,'A文');
    });
}
