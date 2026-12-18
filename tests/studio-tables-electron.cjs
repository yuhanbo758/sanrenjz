'use strict';
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('fs'),path=require('path');
const {tableCore}=require('../app/studio-tables');
const {createPreview}=require('../app/studio-preview');
const {build}=require('../app/studio-design');
const root=process.env.SJZ_TABLE_TEST;
assert(/^sjz-tables-\w{6}$/.test(path.basename(root)));
app.setPath('userData',root);
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
process.env.SANRENJZ_ACCEPTANCE='1';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn) {
    for (let i=0;i<100;i++) {if (await fn()) return;await wait(30);}
    throw Error('未等到 '+fn);
}
async function run() {
    const preview=createPreview();
    const draft=await build({template:'workbook'});
    await preview.open({...draft,round:1},'workbook');
    const win=BrowserWindow.getAllWindows()[0],wc=win.webContents;
    assert(!win.isVisible());
    const frame=wc.mainFrame.frames[0];
    const inner=code=>frame.executeJavaScript(code);
    const outer=code=>wc.executeJavaScript(code);
    assert.equal(await inner('typeof require'), 'undefined');
    assert.equal(await inner('typeof window.sjzGrid'),'function');
    const bytes=tableCore().xlsx([['编号','城市'],['001',' 杭州 '],['002','广州']],require('fflate'));
    const file=Buffer.from(bytes).toString('base64');
    await inner('const $t=id=>document.getElementById(id);true');
    await inner('const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob("'+file+'"),c=>c.charCodeAt(0))],"甲.xlsx"));'+
        'transfer.items.add(new File(["城市,编号\\n杭州,001\\n杭州,003"],"乙.csv"));$t("folder").files=transfer.files;$t("folder").dispatchEvent(new Event("change"));true');
    await until(()=>inner('!$t("run").disabled'));
    const status=await inner('$t("sheet-info").textContent');
    assert.match(status,/4 行数据/,status);
    assert.equal(await inner('$t("sheet-pick").options[1].text'),'合并结果');
    await inner('$t("sheet-pick").selectedIndex=1;$t("sheet-pick").onchange();true');
    await until(()=>inner('!$t("run").disabled'));
    const result=await inner('$t("sheet-query").value="杭";$t("sheet-field").value="1";$t("sheet-trim").checked=true;$t("sheet-key").value="0";$t("run").click();Array.from($t("table").rows,r=>Array.from(r.cells,c=>c.textContent))');
    assert.deepEqual(result,[['编号','城市'],['001','杭州'],['003','杭州']]);
    await until(()=>outer('!document.getElementById("save-xlsx").disabled'));
    wc.debugger.attach('1.3');
    for (const ext of ['xlsx','csv']) {
        const target=path.join(root,'result.'+ext);
        const finished=new Promise((resolve,reject)=>{
            const timeout=setTimeout(()=>reject(Error('未能保存 '+ext)),5000);
            wc.session.once('will-download',(_e,item)=>{
                item.setSavePath(target);
                item.once('done',(_e,state)=>{clearTimeout(timeout);resolve(state);});
            });
        });
        const pt=await outer('(()=>{const b=document.getElementById("save-'+ext+'");b.scrollIntoView();const r=b.getBoundingClientRect();return {x:r.x+5,y:r.y+5}})()');
        for(const type of ['mousePressed','mouseReleased']) await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type,...pt,button:'left',clickCount:1});
        assert.equal(await finished,'completed');
        if(ext==='xlsx') assert.deepEqual(await require('read-excel-file/node')(target),result);
        else assert.deepEqual(tableCore().parse(fs.readFileSync(target,'utf8')),result);
    }
    wc.debugger.detach();
    await inner('$t("clear").click();true');
    await until(()=>outer('document.getElementById("save-xlsx").disabled'));
    assert(await inner('$t("sheet-query").value==="" && !$t("sheet-trim").checked && $t("sheet-key").value==="-2"'));
    preview.close();
    const text=await build({design:{kind:'tools',color:'blue',name:'文件助手',rows:['file','folder','input','run','output'].map(type=>({type,label:type}))},behavior:'upper'});
    await preview.open(text,'txt');
    const f=BrowserWindow.getAllWindows()[0].webContents.mainFrame.frames[0];
    assert.equal(await f.executeJavaScript('(async()=>{const picker=document.getElementById("file"),t=new DataTransfer();for(const name of ["a.txt","b.md","d.exe"])t.items.add(new File([name],name));picker.files=t.files;await picker.onchange({target:picker});document.getElementById("run").click();return document.getElementById("output").value})()'),'A.TXT\nB.MD');
    preview.close();
    console.log('TABLES_OK');
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1);});
