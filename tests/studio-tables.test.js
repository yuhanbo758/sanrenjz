'use strict';
const fs=require('fs'),path=require('path'),os=require('os');
const test=require('node:test'),assert=require('node:assert/strict');
const {tableCore}=require('../app/studio-tables');
const tables=tableCore();
test('表格组件隔离窗口读取多文件、切换工作表、清洗、导出并独立读回',()=>{
    const dir=fs.realpathSync(os.tmpdir());
    const root=fs.mkdtempSync(path.join(dir,'sjz-tables-'));
    const env={...process.env,SJZ_TABLE_TEST:root};
    delete env.ELECTRON_RUN_AS_NODE;
    const r=require('node:child_process').spawnSync(require('electron'),[path.resolve(__dirname,'studio-tables-electron.cjs')],{env,timeout:45000,encoding:'utf8',windowsHide:true});
    if (r.status!==null) {
        assert.equal(path.dirname(fs.realpathSync(root)),dir);
        assert(/^sjz-tables-\w{6}$/.test(path.basename(root)));
        fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
    }
    assert.equal(r.status,0,r.stderr||r.error?.message);
    assert.match(r.stdout,/TABLES_OK/);
});

test('带引号的 CSV 可逆，保留字段中的换行、双引号、逗号及编号',()=>{
    const rows=[['编号','原文'],['0001','甲,"乙"\n  丙'],['0002','末尾空白 ']];
    assert.deepEqual(tables.parse('\ufeff'+tables.csv(rows)),rows);
    assert.deepEqual(tables.parse('A\tB\n甲\t"1\t2"','\t'),[['A','B'],['甲','1\t2']]);
    for (const bad of ['id,name\n1','"a,b','a,b\nx,y,z','']) assert.throws(()=>tables.parse(bad));
});
test('按列名重排，按列筛选后对指定字段去重，保留无主键记录',()=>{
    const rows=tables.merge([{name:'甲',data:[['编号','城市'],['01','杭州 '],['01','昆明']]},
        {name:'乙',data:[['城市','编号'],['杭州','01'],['杭州',''],['杭州','']]}]);
    assert.deepEqual(tables.clean(rows,{query:'杭',field:1,key:0,trim:true}),[['编号','城市'],['01','杭州'],['','杭州'],['','杭州']]);
    assert.equal(tables.clean(rows,{key:-1,trim:true}).length,4);
    assert.throws(()=>tables.merge([{name:'重复',data:[['编号',' 编号 ']]}]),/重复/);
    assert.throws(()=>tables.merge([{name:'甲',data:[['A']]},{name:'乙',data:[['B']]}]),/乙/);
    assert.throws(()=>tables.check([Array(257).fill('a')]));
    assert.throws(()=>tables.check([['a'.repeat(32768)]]));
});
test('禁止公式写入，XLSX 在 AA 列之后仍能正确读取编号和 XML 特殊字符',async()=>{
    const head=Array.from({length:28},(_,i)=>String(i));
    const rows=[head,[...head.slice(0,24),'=2+3','<a href="2">&','003','12345678901234567890']];
    const bytes=Buffer.from(tables.xlsx(rows,require('fflate')));
    const data=await require('read-excel-file/node')(bytes);
    assert.deepEqual(data,rows);
    assert.equal(tables.csv([['=1+1',' @a','-1','+4','-alert']],true),"'=1+1,' @a,-1,+4,'-alert");
});
test('推荐只提交描述，拒绝越界类型，用户取消时不调用模型',async()=>{
    const {recommend,plan}=require('../app/studio-design');
    const request={goal:'合并文件夹中的表格',route:'default',engine:'codex',files:['private.txt']};
    let calls=0,reply={kind:'tools',reason:'可以使用表格模板',workbook:true};
    const ai={handle:async(_,r,progress,prompt)=>{
        assert(!JSON.stringify([r,prompt]).includes('private.txt'));
        calls++;return {text:JSON.stringify(reply)};
    }};
    assert((await recommend(request,ai,()=>false)).canceled);
    assert.equal(calls,0);
    const choice=await recommend(request,ai,()=>true);
    assert(choice.design.rows.some(r=>r.type==='folder'));
    reply={kind:'rust',reason:'xxx',workbook:true};
    await assert.rejects(recommend(request,ai,()=>true));
    reply={name:'导入表格',color:'blue',rows:['sheets','file','folder','output'].map(type=>({type,label:type}))};
    const result=await plan({...request,kind:'tools'},ai,()=>true);
    assert.deepEqual(result.design.rows.map(r=>r.type),['sheets','folder','input','run','table']);
});
test('原有文本工具不嵌入表格库，表格工具保持沙箱并支持恢复独立源码',async()=>{
    const {build}=require('../app/studio-design');
    const {toolPage}=require('../app/studio-plugins');
    const {embedded}=require('../app/studio-revisions');
    const text=await build({template:'unique'}),grid=await build({template:'workbook'});
    assert(!toolPage(text.source,text.files).includes('sheet-save'));
    const page=toolPage(grid.source,grid.files);
    assert(page.includes('sandbox="allow-scripts"')&&!page.includes('allow-downloads'));
    assert.equal(require('../app/studio-files').main(embedded(page).source),grid.source);
});
