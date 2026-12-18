'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('path');
const fs=require('fs');
const {build,normalize,catalog}=require('../app/studio-design');
const {createStudioService}=require('../app/studio-service');
const {cases}=require('../app/studio-trials');
const {checkSource}=require('../app/studio-check');
const common={engine:'codex',route:'default'};
const layout=()=>({kind:'tools',color:'teal',name:'格式转换',rows:['input','run','output'].map(type=>({type,label:type}))});

test('插件开发控件与旧版工作流入口的 ID 保持唯一',()=>{
    const ids=[...fs.readFileSync(path.resolve('assets/studio.html'),'utf8').matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
    assert.equal(new Set(ids).size,ids.length);
    for(const id of ['studio-hub','studio-canvas','studio-remove','studio-remove-field']) assert(ids.includes(id));
});
test('全部本地模板能够离线生成，附带有效断言，无需模型',async()=>{
    const templates=catalog();
    assert.equal(templates.length,9);
    for (const t of templates) {
        const d=await build({template:t.id});
        assert.equal(d.name,t.name);
        assert.equal(typeof cases(d.cases)[0].expected,'string');
        if (t.kind==='tools') assert((await checkSource(t.kind,d.source,{files:d.files})).ok);
        else if(t.kind==='python') assert.match(d.source,/if __name__ == "__main__"/);
        else assert.match(d.source,/fn main/);
    }
});
test('在隐藏 Tk 窗口点击转换并读回温度结果',{skip:!process.env.SJZ_TEST_PYTHON},async()=>{
    const d=await build({template:'pytemp'});
    const harness=[
        'import tkinter as tk',
        'class Hidden(tk.Tk):',
        '    def __init__(self):',
        '        super().__init__()',
        '        self.withdraw()',
        '    def mainloop(self):',
        '        texts=[i for i in self.winfo_children() if isinstance(i,tk.Text)]',
        '        texts[0].insert("1.0","100")',
        '        next(b for b in self.winfo_children() if isinstance(b,tk.Button)).invoke()',
        '        assert texts[1].get("1.0","end-1c")=="212"',
        '        self.destroy()',
        'tk.Tk=Hidden'
    ].join('\n');
    const host={environment:{resolve:async()=>({executable:process.env.SJZ_TEST_PYTHON})}};
    const r=await require('../app/studio-preview').pythonPreview({...d,source:harness+'\n'+d.source},host,new AbortController().signal);
    assert(r.finished);
});
test('组件和模板参数需要验证，拒绝重复组件、越界类别和缺失字段',async()=>{
    const valid=layout();
    for (const rows of [[],valid.rows.slice(1),[...valid.rows,valid.rows[0]],
        [...valid.rows,{type:'table',label:'表格'}],[...valid.rows,{type:'script',label:'脚本'}],
        [...valid.rows,{type:'choice',label:'选择',value:'A||B'}]]) assert.throws(()=>normalize({...valid,rows}));
    assert.throws(()=>normalize({...valid,kind:'rust'}));
    await assert.rejects(build({template:'constructor'}));
    await assert.rejects(build({design:valid,behavior:'prefix'}));
});
test('设计文本只作为数据插入，AI 取消后无调用，模型提示不进入导出简介',async()=>{
    const design=layout();
    design.rows[0].label='</label><script>bad()</script>';
    const local=await build({design,behavior:'upper'});
    assert(!local.source.includes('<script>'));
    let count=0;
    const assistant={handle:async()=>{count++;return {text:'{"body":"return text.trim();"}'};}};
    const r={...common,design,behavior:'ai',goal:'trim custom request'};
    assert((await build(r,assistant,async()=>false))===null);
    assert.equal(count,0);
    const d=await build(r,assistant,async()=>true);
    assert.equal(count,1);assert(!d.description.includes('custom request'));assert.match(d.files[1].source,/return text.trim/);
    await assert.rejects(build(r,{handle:async()=>({text:'{"body":"</script>"}'})},async()=>true));
});
test('项目中心按引擎模型隔离，按 ID 匹配已安装插件，识别失败、草稿及插件移除',async t=>{
    const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-hub-'));
    const installed=[{id:'tools:example',engine:'tools',studioKind:'tools',name:'示例'}];
    const service=createStudioService({host:{list:async()=>installed},backups:path.join(root,'backups'),
        storage:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()},
        manager:()=>({}),notify(){},assistant:{},window:()=>null});
    t.after(()=>{service.close();fs.rmSync(root,{force:true,recursive:true});});
    const call=(op,p={})=>service.handle('draft-'+op,{...common,...p});
    const d=await call('design',{template:'unique'});
    const state={mode:'tools',turns:[{role:'user',content:'对话内容'}],report:'× 1',cases:d.cases};
    const a=await call('project-save',{state,token:d.token,title:'去重'});
    await call('project-save',{state:{mode:'edit',turns:[],target:'tools:example'},title:'已安装'});
    const center=(await call('center')).items;
    assert.equal(center.find(p=>p.id===a.id).status,'failed');
    assert(center.some(p=>p.status==='installed'&&p.name==='示例'));
    assert(!JSON.stringify(center).includes('对话内容'));
    assert(!(await call('center',{route:'other'})).items.length);
    await call('project-save',{project:a.id,revision:a.revision,state:{...state,report:'✓ 1'},token:d.token});
    installed.pop();
    const changed=(await call('center')).items;
    assert(changed.some(p=>p.status==='missing'));
    assert(changed.some(p=>p.status==='draft'&&p.designed&&p.passed&&p.cases===1));
    assert.deepEqual((await call('project-open',{project:a.id})).draft.design,d.design);
});
