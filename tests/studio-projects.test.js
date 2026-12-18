'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const parts=require('../app/studio-files');
const {createRevisions}=require('../app/studio-revisions');
const {createProjects}=require('../app/studio-projects');
const {createStudioPlugins}=require('../app/studio-plugins');
const {cases,runTrials}=require('../app/studio-trials');
const {checkSource}=require('../app/studio-check');
const assets=path.resolve(__dirname,'../assets');

test('切换模型后忽略过时的项目列表，新对话保留本模型历史',async()=>{
    const pending={},model={value:'first'},window={};
    const nodes={projects:{replaceChildren(...options){this.options=options;},add(option){this.options.push(option);}},rename:{},delete:{}};
    require('node:vm').runInNewContext(fs.readFileSync(path.join(assets,'studio-sessions.js'),'utf8'),{
        window,Option:class {constructor(label,value){this.value=value;}}
    });
    const sessions=window.createStudioSessions({model,el:id=>nodes[id],prefs:{},save(){},
        call:(_,data)=>new Promise(resolve=>{pending[data.route]=resolve;})});
    const first=sessions.list();
    sessions.reset(true);
    model.value='second';
    const second=sessions.list();
    pending.second({items:[{id:'new',time:1,title:'新模型'}]});await second;
    pending.first({items:[{id:'old',time:1,title:'旧模型'}]});await first;
    sessions.reset();
    assert.equal(nodes.projects.options[1].value,'new');
    sessions.reset(true);
    assert.equal(nodes.projects.options.length,1);
});

function fixture(t) {
    const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-project-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
    const folder=path.join(root,'demo');
    fs.mkdirSync(folder);
    const item={id:'tools:demo',engine:'tools',name:'示例',path:folder,studioKind:'rust'};
    const file=path.join(folder,'main.rs');
    fs.writeFileSync(file,'fn main() {}');
    const manager=()=>({pluginDir:root,pluginWindows:new Map(),pluginProcesses:new Map()});
    const host={list:async()=>[item],environment:{resolve:async()=>({executable:process.env.SJZ_TEST_PYTHON})}};
    return {root,folder,item,file,host,manager,backups:path.join(root,'backups'),assets};
}

test('入口及多个模块整体撤销，保留独立数据，拒绝预览后修改的模块',async t=>{
    const f=fixture(t),r=createRevisions(f),id=f.item.id;
    const initial=await r.read(id);
    const data=path.join(f.folder,'data.txt');
    fs.writeFileSync(data,'原数据');
    const modules=parts.normalize('rust',[{name:'mod.rs',source:'pub mod calc;'},{name:'calc.rs',source:'pub fn value() {}'}]);
    const main='mod sjz_parts; fn main() {sjz_parts::calc::value()}';
    const first=await r.replace(id,initial.digest,main,false,modules);
    const modified=modules.map(m=>({...m,source:m.source+'\n'}));
    const second=await r.replace(id,first.digest,main,false,modified);
    assert.notEqual(first.digest,second.digest);
    const diff=await r.history(id,first.digest);
    assert.match(diff.source,/sjz_parts\/calc.rs/);
    await r.restore(id,initial.digest,second.digest);
    assert.deepEqual((await r.read(id)).files,[]);
    await r.restore(id);
    assert.deepEqual((await r.read(id)).files,modified);
    fs.writeFileSync(path.join(f.folder,'sjz_parts/calc.rs'),'// 手动修改');
    await assert.rejects(r.restore(id),/改变/);
    assert.equal(fs.readFileSync(data,'utf8'),'原数据');
});
test('辅助文件不允许跨目录、错误扩展名、重复或链接；入口替换失败恢复所有原模块',t=>{
    const f=fixture(t);
    for(const name of ['../a.rs','C:/a.rs','bad.js','NUL.rs','aux.rs','a/b.rs'])
        assert.throws(()=>parts.normalize('rust',[{name,source:'1'}]));
    const old=[{name:'mod.rs',source:'old'}];
    assert.throws(()=>parts.normalize('rust',[...old,...old]));
    parts.write(f.folder,old);
    assert.throws(()=>parts.swap(f.folder,old,[{name:'mod.rs',source:'new'},{name:'test.rs',source:'test'}],()=>{throw Error('写入失败');}),/写入失败/);
    assert.deepEqual(parts.read(f.folder,'rust'),old);
    fs.symlinkSync(f.root,path.join(f.folder,'sjz_parts/other.rs'),'junction');
    assert.throws(()=>parts.read(f.folder,'rust'));
});
test('本地项目跨服务重启可续写，模型隔离、并发冲突、记录损坏和删除',async t=>{
    const f=fixture(t);
    const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
    const prompts=[];
    const assistant={handle:async(op,r,_,prompt)=>{
        prompts.push(prompt);
        return {text:JSON.stringify({name:'助手',description:'测试',keywords:[],source:'<main>文本</main>',
            files:[{name:'demo.js',source:'window.sjzTransform=x=>x.toUpperCase()'}]})};
    }};
    const root=path.join(f.root,'local');
    const start=()=>{
        const plugins=createStudioPlugins({...f,assistant});
        return {plugins,project:createProjects({root,storage,plugins}).handle};
    };
    const {plugins,project}=start();
    const common={engine:'codex',route:'default'};
    const messages=[{role:'user',content:'第一轮'}];
    const a=await plugins.generate({...common,kind:'tools',multi:true,messages});
    const saved=project('draft-project-save',{...common,state:{turns:messages},token:a.token,title:'第一次'});
    const second=start();
    const open={...common,project:saved.id,revision:saved.revision};
    assert.throws(()=>second.project('draft-project-open',{...open,route:'other'}),/模型/);
    assert.throws(()=>second.project('draft-project-open',{...open,project:'../bad'}));
    const restored=second.project('draft-project-open',open);
    assert.notEqual(restored.draft.token,a.token);
    assert.deepEqual(restored.state.turns,messages);
    const b=await second.plugins.generate({...common,kind:'tools',previousToken:restored.draft.token,messages:[{role:'user',content:'继续'}]});
    assert.equal(b.round,2);assert.match(prompts[1],/第一轮/);assert.match(prompts[1],/demo.js/);
    const changed=second.project('draft-project-rename',{...open,title:'新名字'});
    assert.throws(()=>second.project('draft-project-delete',open),/变化/);
    const file=path.join(root,saved.id+'.sjz'),bytes=fs.readFileSync(file);
    fs.writeFileSync(file,'损坏');
    assert.equal(second.project('draft-project-list',common).unreadable,1);
    assert.throws(()=>second.project('draft-project-save',{...open,state:{turns:[]}}));
    assert.equal(fs.readFileSync(file,'utf8'),'损坏');
    fs.writeFileSync(file,bytes);
    second.project('draft-project-delete',{...open,revision:changed.revision});
    assert(!fs.existsSync(file));
    storage.isEncryptionAvailable=()=>false;
    assert.throws(()=>second.project('draft-project-save',{...common,state:{turns:[]}}),/加密/);
});
test('用例保留引号内的换行、首尾空格和空输出，限制批次数量',()=>{
    assert.deepEqual(cases('" a\\n" => " A\\n"\nx =>\nabc'),[{text:' a\n',expected:' A\n'},{text:'x',expected:''},{text:'abc'}]);
    assert.throws(()=>cases('x\n'.repeat(6)));
    assert.throws(()=>cases('"abc'));
});
test('Python 草稿不安装即可多例实测，辅助模块报错按行反馈且不暴露异常参数',{skip:!process.env.SJZ_TEST_PYTHON},async t=>{
    const {host}=fixture(t);
    const draft={kind:'python',source:'from sjz_parts.calc import convert\ndef sjz_transform(s): return convert(s)',
        files:[{name:'calc.py',source:'def convert(s):\n if not s: raise ValueError("secret test message")\n return s.upper()'}]};
    const signal=new AbortController().signal;
    const r=await runTrials({draft,host,signal,tests:cases('abc => ABC\n"" => EMPTY\nfoo => wrong')});
    assert.deepEqual(r.results.map(v=>v.ok),[true,false,false]);
    assert.match(r.results[1].error,/ValueError.*calc.py.*2/);
    assert(!JSON.stringify(r).includes('secret test message'));
    draft.files[0].source='def convert(:';
    assert.match((await checkSource('python',draft.source,{files:draft.files,host,signal})).error,/calc.py/);
});
