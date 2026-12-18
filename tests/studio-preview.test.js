'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('path');
const {cases,caseText,suggestCases,supportsTests}=require('../app/studio-trials');
const {pythonPreview}=require('../app/studio-preview');
const {createStudioService}=require('../app/studio-service');

test('建议用例保留文本中的箭头、引号、换行和空字符串，重复输入合并',()=>{
    const pair={input:' "a => b"\n\\ ',expected:'=>""'};
    const output=caseText({cases:[pair,pair,{input:'',expected:''}]});
    assert.equal(output.count,2);
    assert.deepEqual(cases(output.text),[{text:pair.input,expected:pair.expected},{text:'',expected:''}]);
    assert.deepEqual(cases('"a => b"'),[{text:'a => b'}]);
    assert.deepEqual(cases('a => b => c'),[{text:'a',expected:'b => c'}]);
});
test('不接受冲突、额外操作、非文本和超出限额的建议',()=>{
    const pair={input:'a',expected:'A'};
    for (const rows of [[],null,[null],[{...pair,expected:1}],[{...pair,run:true}],
        [pair,{...pair,expected:'b'}],Array(6).fill(pair),[{...pair,input:'a'.repeat(6000)}]]) {
        assert.throws(()=>caseText({cases:rows}));
    }
});
test('出题请求只含名称、简介和开发要求，模型不得跨会话切换',async()=>{
    const model={engine:'opencode',route:'local'};
    const draft={name:'转换',description:'转大写',source:'secret-body',files:[{name:'secret.js'}],context:{...model,requests:['大写']}};
    let calls=0;
    const assistant={handle:async(op,r,_,instruction)=>{
        calls++;
        assert.equal(op,'chat');
        assert.equal(r.route,'local');
        assert(!JSON.stringify([r,instruction]).includes('secret'));
        assert.deepEqual(JSON.parse(r.messages[0].content),{name:'转换',description:'转大写',requests:['大写']});
        return {text:'{"cases":[{"input":"a","expected":"A"}]}'};
    }};
    await assert.rejects(suggestCases(draft,{...model,engine:'codex'},assistant),/模型/);
    const result=await suggestCases(draft,model,assistant);
    assert.equal(result.text,'"a" => "A"');
    assert.equal(calls,1);
    assert(!supportsTests({kind:'page',source:'sjzTransform'}));
    assert(supportsTests({...draft,kind:'tools',files:[{source:'window.sjzTransform=x=>x'}]}));
});
test('预览拒绝伪造令牌，取消本机运行不启动进程，取消出题不发送模型请求',async t=>{
    let calls=0;
    const service=createStudioService({assets:path.resolve('assets'),host:{},manager:()=>({}),window:()=>null,notify(){},
        assistant:{handle:async()=>{calls++;return {text:JSON.stringify({name:'测试',keywords:[],description:'预览',
            source:'import tkinter as tk\ndef sjz_transform(x): return x\nif __name__=="__main__": tk.Tk().mainloop()'})};}},
        dialog:{showMessageBox:async()=>({response:0})},exclusive:()=>assert.fail('取消时禁止执行')});
    t.after(()=>service.close());
    for(const op of ['draft-preview','draft-cases']) await assert.rejects(service.handle(op,{token:'fake'}),/失效/);
    const common={engine:'codex',route:'default'};
    const d=await service.handle('draft-create',{...common,kind:'python',messages:[{role:'user',content:'测试'}]});
    for(const op of ['draft-preview','draft-cases']) assert.deepEqual(await service.handle(op,{...common,token:d.token}),{canceled:true});
    assert.equal(calls,1);
});
const py=process.env.SJZ_TEST_PYTHON;
test('实测 Python 独立解释器选择、辅助模块、隐藏 Tk 事件、异常脱敏与中止',{skip:!py},async()=>{
    const host={python:{resolveRuntime:async id=>{assert.equal(id,'python:sample');return {executable:py};}}};
    const draft={id:'python:sample',source:'from sjz_parts.gui import test\ntest()',
        files:[{name:'gui.py',source:'import tkinter as tk\ndef test():\n root=tk.Tk()\n root.withdraw()\n v=tk.StringVar()\n b=tk.Button(root,command=lambda:v.set("ok"))\n root.after(10,b.invoke)\n root.after(50,root.destroy)\n root.mainloop()\n assert v.get()=="ok"'}]};
    const controller=new AbortController();
    assert.deepEqual(await pythonPreview(draft,host,controller.signal),{finished:true});
    draft.files[0].source='def test():\n raise ValueError("private-text")';
    await assert.rejects(pythonPreview(draft,host,controller.signal),e=>/ValueError.*gui.py.*2/.test(e.message)&&!e.message.includes('private-text'));
    draft.files[0].source='def test():\n import time\n time.sleep(15)';
    const pending=pythonPreview(draft,host,controller.signal);
    setTimeout(()=>controller.abort(),200);
    assert.deepEqual(await pending,{canceled:true});
});
