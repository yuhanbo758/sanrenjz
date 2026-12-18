'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const {analyze,merge,infer}=require('../app/studio-dependencies');
const {createStudioService}=require('../app/studio-service');
const {extractZip,findRoots}=require('../app/plugin-import');
const {sharedSpec}=require('../app/studio-export');

test('Python 多模块导入名映射，排除注释、字符串、标准库和项目内模块',()=>{
    const result=analyze({kind:'python',source:'import tkinter as tk, json\nfrom sjz_parts.calc import f\n# import fake\n"""doc\nimport other\n"""\nfrom PIL.Image import open\nimport cv2 as cv, yaml',
        files:[{source:'from . import helper\nimport requests\nfrom PIL import Image'}]});
    assert.deepEqual(result.names,['PIL','cv2','yaml','requests']);
    assert.deepEqual(result.list,['Pillow','opencv-python','PyYAML','requests']);
    assert.deepEqual(merge('python','Pillow==10.2.0\nrequests>=2',result.list).added,['opencv-python','PyYAML']);
});
test('Rust 路径、别名和内部模块去重，保留精确版本',()=>{
    const p=analyze({kind:'rust',source:'mod calc; use std::io; use serde_json as json; // use hello;\nfn main(){calc::run();json::to_string(0);}',
        files:[{source:'use crate::calc; itoa::Buffer::new(); /* use fake; */'}]});
    assert.deepEqual(p.names,['serde_json','itoa']);
    assert.equal(merge('rust','itoa=1.0.15',p.list).spec,'itoa=1.0.15\nserde_json=1');
});
test('AI 只收到导入名，拒绝无关包、命令行及清单注入',async()=>{
    const ai=packages=>({handle:async(op,request)=>{
        assert.deepEqual(JSON.parse(request.messages[0].content),{kind:'python',imports:['PIL']});
        return {text:JSON.stringify({packages})};
    }});
    const run=p=>infer('python',['PIL'],{engine:'codex',route:'default',source:'private'},ai(p));
    assert.deepEqual(await run(['Pillow']),['Pillow']);
    for(const value of [['other'],['--extra-index'],['Pillow\nother'],['Pillow #comment'],[null]]) await assert.rejects(run(value));
});
function fixture(t) {
    const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-code-'));
    const filename=path.join(root,'插件.zip'),installed=[];
    const manager={pluginDir:root,pluginWindows:new Map(),pluginProcesses:new Map()};
    const host={python:{userData:root,pluginDir:root},list:async()=>installed};
    const dialog={showMessageBox:async()=>({response:1}),showSaveDialog:async()=>({filePath:filename})};
    const assistant={handle:async()=>({text:JSON.stringify({name:'示例',description:'测试转换',keywords:[],source:'<main>test</main>',
        files:[{name:'calc.js',source:'window.sjzTransform=x=>x'}]})})};
    const service=createStudioService({host,manager:()=>manager,dialog,assistant,window:()=>null,notify(){},
        assets:path.resolve('assets'),icons:path.resolve('build'),backups:path.join(root,'backups')});
    t.after(()=>{service.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:3});});
    const call=(op,data)=>service.handle('draft-'+op,{engine:'codex',route:'default',...data});
    const create=()=>call('create',{kind:'tools',multi:true,messages:[{role:'user',content:'大写'}]});
    return {call,create,filename,root,installed,dialog};
}
test('手工检查不消耗草稿，非法模块和错误脚本不落盘，保存后新稿可继续开发',async t=>{
    const {create,call}=fixture(t),d=await create();
    const req={token:d.token,source:d.source,files:d.files};
    await assert.rejects(call('modify',{...req,token:'expired'}),/失效/);
    await assert.rejects(call('modify',{...req,files:[{name:'../calc.js',source:'x'}]}),/文件名/);
    await assert.rejects(call('modify',{...req,source:'<main><script>(</script></main>'}),/脚本/);
    await assert.rejects(call('modify',{...req,files:[]}),/移除/);
    for (let i=0;i<12;i++) assert((await call('modify',{...req,checkOnly:true})).check.ok);
    const edited=await call('modify',{...req,source:'<main>新版</main>'});
    assert.equal(edited.runtimeId,d.runtimeId);
    assert.equal(edited.round,2);
    assert.notEqual(edited.token,d.token);
});
test('草稿 ZIP 沿用导入协议，已安装版本重建导出不夹带私有文件，拒绝过期源码',async t=>{
    const {create,call,filename,root,installed,dialog}=fixture(t),d=await create();
    dialog.showMessageBox=async()=>({response:0});
    assert((await call('export',{token:d.token})).canceled);assert(!fs.existsSync(filename));
    dialog.showMessageBox=async()=>({response:1});
    const result=await call('export',{token:d.token});
    assert.match(result.sha256,/^[0-9a-f]{64}$/);
    const dest=path.join(root,'import');
    extractZip(filename,dest);
    const [item]=findRoots(dest);
    const folder=path.join(root,path.basename(item.path));fs.renameSync(item.path,folder);
    installed.push({id:d.runtimeId,path:folder,engine:'tools',studioKind:'tools',name:d.name});
    const current=await call('read',{id:d.runtimeId});
    assert.deepEqual(current.files,d.files);
    fs.writeFileSync(path.join(folder,'config.json'),'private');
    fs.mkdirSync(path.join(folder,'.runtime'));fs.writeFileSync(path.join(folder,'.runtime','private.txt'),'private');
    await call('export',current);
    const entries=Object.keys(require('fflate').unzipSync(fs.readFileSync(filename)));
    assert(entries.every(k=>!k.includes('config.json')&&!k.includes('.runtime')));
    fs.appendFileSync(path.join(folder,'sjz_parts','calc.js'),'\n//local');
    await assert.rejects(call('export',current),/已变化/);
    await assert.rejects(call('modify',current),/已变化/);
});
test('随 ZIP 的清单仅供核对，拒绝包含额外源的定义',t=>{
    const {root}=fixture(t);
    const spec=path.join(root,'sjz-dependencies.txt');
    fs.writeFileSync(spec,'six==1.17.0');assert.deepEqual(sharedSpec(root,'python'),['six==1.17.0']);
    fs.writeFileSync(spec,'-r path');assert.throws(()=>sharedSpec(root,'python'));
});
