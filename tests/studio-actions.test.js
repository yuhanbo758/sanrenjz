'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('path'),fs=require('fs'),os=require('os');
const {tableCore}=require('../app/studio-tables');
const {createStudioService}=require('../app/studio-service');
const {catalog,normalize}=require('../app/studio-flows');
const {choices,suggestions,checkSequence,workbook}=require('../app/studio-actions');

function fixture(t) {
    const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'sjz-actions-'));
    t.after(()=>{
        assert.equal(path.dirname(fs.realpathSync(root)),base);
        assert.equal(fs.realpathSync(root),root);
        fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
    });
    const file=(name,data)=>{
        const dest=path.join(root,name);fs.writeFileSync(dest,data);return dest;
    };
    return {root,file};
}

test('按整批类型和可用插件推荐，隐藏工具、未安装插件和不匹配的 Python 不可选',()=>{
    const python={id:'python:demo',engine:'python',name:'统计',_metadata:{fileInput:{extensions:['pdf']}}};
    const rows=catalog([python,{id:'tools:sanrenjz-tools-pdf-studio',name:'PDF'},
        {id:'tools:sanrenjz-tools-image-optimizer',name:'图片'}, {id:'tools:sanrenjz-tools-file-batch',hidden:true}]);
    function ids(paths) {
        const filtered=choices(rows,paths,{python:{fileHandlers:files=>files.every(p=>p.endsWith('.pdf'))?[python]:[]}});
        return suggestions(filtered,paths).map(f=>normalize(f,filtered).steps[0].id);
    }
    assert.deepEqual(ids(['a.png','b.pdf']),['copy']);
    assert.deepEqual(ids(['a.pdf']),['file:merge','file:split','copy','send:python:demo']);
    assert.deepEqual(ids(['a.PNG','b.WebP']),['image','copy']);
    assert.deepEqual(ids(['a.tsv','b.xlsx']),['workbook','workbook','copy']);
    assert.deepEqual(ids(['~$未保存.xlsx']),['copy']);
    assert(!ids([]).includes('workbook'));
    assert.throws(()=>checkSequence({steps:[{id:'file:split'},{id:'copy'}]},['a.pdf']),/最后一步/);
    assert.throws(()=>checkSequence({steps:[{id:'workbook'},{id:'workbook'}]},['a.csv']),/文件类型/);
});

test('表格规划不传正文和文件，助手不重复弹窗，编辑器仍可取消且执行前校验文件',async t=>{
    const {root,file}=fixture(t),csv=file('不该发送的名字.csv','编号,姓名\n001,甲\n001,乙\n');
    let ok=true,requests=0,prompts=0;
    const api=createStudioService({host:{list:async()=>[]},manager:()=>({}),window:()=>null,
        assistant:{async handle(op,request,_,instruction){
            requests++;
            assert.equal(op,'chat');
            assert.deepEqual(request.messages,[{role:'user',content:'按编号去重'}]);
            assert(!/不该发送|正文|甲|乙/.test(JSON.stringify(request)+instruction));
            assert(instruction.includes('.csv'));
            const list=JSON.parse(instruction.split('可选项：').at(-1));
            return {text:JSON.stringify({name:'合并',steps:[{index:list.find(([i,v])=>v.includes('合并 Excel'))[0],key:'编号',path:'不接受指定输出位置'}]})};
        }},
        dialog:{showOpenDialog:async()=>({filePaths:[root]}),showMessageBox:async()=>{prompts++;return {response:ok?1:0};}},
        backups:path.join(root,'backups'),assets:path.resolve('assets'),icons:path.resolve('build'),notify(){},
        exclusive:fn=>fn(new AbortController().signal)});
    t.after(()=>api.close());
    const call=(op,data)=>api.handle('flow-'+op,{engine:'codex',route:'default',paths:[csv],goal:'按编号去重',quick:true,...data},()=>{});
    await call('choices');
    assert.equal(prompts,0);
    const {flow}=await call('assist',{text:'正文'});
    assert.deepEqual(flow.steps,[{id:'workbook',key:'编号',sheet:'',format:'xlsx',trim:false}]);
    ok=false;
    assert.equal(prompts,0);
    assert((await call('run',{flow,quick:false})).canceled);
    assert.equal(prompts,1);assert.equal(requests,1);
    assert(!fs.readdirSync(root).some(p=>p.startsWith('三人聚智-')));
    ok=true;
    const result=await call('run',{flow});
    assert.equal(prompts,1);
    assert.deepEqual(await require('read-excel-file/node')(result.files[0]),[['编号','姓名'],['001','甲']]);
    await assert.rejects(call('run',{flow,paths:[file('a.pdf','pdf')]}),/未安装|隐藏/);
    fs.renameSync(csv,csv+'.old');
    await assert.rejects(call('run',{flow}),/文件不可用/);
});

test('真实 XLSX 和 TSV 按表头重排，空键保留，原始文件不变，输出在新目录',async t=>{
    const {file,root}=fixture(t),core=tableCore();
    const a=file('数据.xlsx',core.xlsx([['编号','城市'],['001',' 杭州 '],['','广州']],require('fflate')));
    const b=file('补充.tsv','城市\t编号\n上海\t001\n南京\t002\n苏州\t\n');
    const before=[a,b].map(f=>fs.readFileSync(f));
    const run=options=>workbook([a,b],options,root,new AbortController().signal);
    const r=await run({key:'编号',trim:true});
    assert.deepEqual(await require('read-excel-file/node')(r.file),[['编号','城市'],['001','杭州'],[null,'广州'],['002','南京'],[null,'苏州']]);
    const csv=await run({key:'*',format:'csv'});
    assert.notEqual(path.dirname(csv.file),path.dirname(r.file));
    assert.match(fs.readFileSync(csv.file,'utf8'),/上海/);
    await assert.rejects(run({key:'不存在'}),/未找到去重列/);
    await assert.rejects(run({format:'exe'}),/格式/);
    await assert.rejects(run({sheet:'没有这张表'}),/数据.xlsx/);
    assert.deepEqual([a,b].map(f=>fs.readFileSync(f)),before);
    await assert.rejects(workbook([a,file('错误.csv','名称,编号\n甲,002')],{},root,new AbortController().signal),/表头/);
    assert.equal(fs.readdirSync(root).filter(p=>p.startsWith('三人聚智-')).length,2);
});
