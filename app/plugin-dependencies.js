'use strict';
const path=require('path');
const fs=require('fs');
const {randomUUID}=require('crypto');
const {activate,read,store,rootFor,command,rustTools}=require('./studio-environments');
const win=process.platform==='win32';
const python=dir=>path.join(dir,win?'Scripts/python.exe':'bin/python');

function packages(kind,text) {
    if (typeof text!=='string'||text.length>4000) throw Error('依赖列表过长。');
    const list=text.split(/\r?\n/).map(line=>line.split('#')[0].trim()).filter(Boolean);
    const rule=kind==='python'?/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}(?:(?:==|>=|~=|<=|>|<)\d[\w.+-]*)?$/:/^[a-zA-Z][a-zA-Z0-9_-]{0,63}=\d+(?:\.\d+){0,2}$/;
    const names=new Set();
    if (list.length>40) throw Error('最多支持 40 项直接依赖。');
    for (const spec of list) {
        const name=spec.split(/[=<>~]/)[0].toLowerCase().replace(/[-_.]+/g,'-');
        if (!rule.test(spec)||names.has(name)) throw Error('依赖格式错误或名称重复，请按示例每行填写一个包。');
        names.add(name);
    }
    return list;
}
function current(root,id) {
    const dir=store(root,id),data=read(dir);
    if (!data) return null;
    if (data.id!==id||!/^[0-9a-f]{24}$/.test(data.key)||!Array.isArray(data.list)) throw Error('独立环境记录无效。');
    return {...data,dir:path.join(dir,data.key)};
}
async function resolvePython(manager,id) {
    const base=await manager.environment.resolve();
    const data=current(rootFor(manager.userData),id);
    if (!data) return base;
    if (data.base!==base.executable||data.version!==base.version) throw Error('基础解释器已变更，请重新创建该插件的独立环境或切回共享。');
    if (!fs.existsSync(path.join(data.dir,'pyvenv.cfg'))) throw Error('独立环境已损坏，请重建。');
    const info=await manager.environment.inspect(python(data.dir));
    if (path.resolve(info.prefix)!==path.resolve(data.dir)) throw Error('独立解释器路径异常，请重建。');
    return {...info,mode:'venv',env:{...require('./python-environment').createPythonEnv(info,base.env),VIRTUAL_ENV:data.dir,PIP_REQUIRE_VIRTUALENV:'1',PYTHONNOUSERSITE:'1'}};
}
function cargoEnv(dir,tools) {
    return {...process.env,CARGO_HOME:path.join(dir,'cargo'),CARGO_TARGET_DIR:path.join(dir,'target'),RUSTC:tools.rustc};
}
// 工作目录由宿主创建，插件只提供 main.rs，不能替换清单、构建脚本或 Cargo 配置。
async function buildRust(root,id,source,signal,check=false,files=[]) {
    if (!root) return;
    const data=current(root,id);
    if (!data) return;
    const tools=rustTools(root);
    const dir=fs.mkdtempSync(path.join(data.dir,'build-'));
    try {
        for (const name of ['Cargo.toml','Cargo.lock']) fs.copyFileSync(path.join(data.dir,name),path.join(dir,name));
        require('./studio-files').write(dir,files);
        fs.writeFileSync(path.join(dir,'main.rs'),source);
        await command(tools.cargo,['build','--frozen','--quiet'],dir,signal,{...cargoEnv(dir,tools),CARGO_HOME:path.join(data.dir,'cargo')});
        if (check) return true;
        const result=path.join(dir,'result'+(win?'.exe':''));
        fs.renameSync(path.join(dir,'target','debug','sjz_tool'+(win?'.exe':'')),result);
        return result;
    } finally {if (check||!fs.existsSync(path.join(dir,'result'+(win?'.exe':'')))) fs.rmSync(dir,{recursive:true,force:true});}
}
async function setup({root,id,kind,list,base,signal,progress,idle}) {
    const parent=store(root,id),key=randomUUID().replaceAll('-','').slice(0,24),dir=path.join(parent,key);
    fs.mkdirSync(parent,{recursive:true});
    if (!fs.lstatSync(parent).isDirectory()) throw Error('环境目录异常。');
    fs.mkdirSync(dir);
    try {
        if (kind==='python') {
            progress('正在创建独立 Python 环境…');
            await command(base.executable,['-I','-m','venv',dir],dir,signal,base.env);
            const env={...base.env,PIP_CONFIG_FILE:win?'nul':'/dev/null',PIP_REQUIRE_VIRTUALENV:'1'};
            const pip=['-I','-m','pip','--isolated','--require-virtualenv','--disable-pip-version-check'];
            if (list.length) {
                progress('正在安装插件依赖…');
                await command(python(dir),[...pip,'install','--index-url','https://pypi.org/simple/','--only-binary=:all:',...list],dir,signal,env);
            }
            await command(python(dir),[...pip,'check'],dir,signal,env);
        } else {
            if (!list.length) throw Error('请指定 Cargo 依赖或切回标准库。');
            const tools=rustTools(root);
            const deps=list.map(x=>{const [name,v]=x.split('=');return name+' = "'+(v.split('.').length===3?'=':'')+v+'"';});
            fs.writeFileSync(path.join(dir,'Cargo.toml'),'[package]\nname="sjz_tool"\nversion="0.1.0"\nedition="2021"\n[[bin]]\nname="sjz_tool"\npath="main.rs"\n[dependencies]\n'+deps.join('\n')+'\n');
            fs.writeFileSync(path.join(dir,'main.rs'),'fn main() {}');
            progress('正在下载并锁定 Cargo 依赖…');
            await command(tools.cargo,['build','--quiet'],dir,signal,cargoEnv(dir,tools));
        }
        signal.throwIfAborted();
        await idle();
        signal.throwIfAborted();
        activate(parent,{id,key,list,base:base?.executable,version:base?.version});
    } catch(e) {fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});throw e;}
}
module.exports={packages,current,resolvePython,setup,buildRust};
