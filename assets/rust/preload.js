'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {execFile} = require('child_process');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const win = process.platform==='win32';
const suffix = win?'.exe':'';
const programDir=process.argv.find(s=>s.startsWith('--sjz-rust-dir='))?.slice('--sjz-rust-dir='.length)||__dirname;
const file = path.join(programDir,'main.rs');
const modules=process.env.SANRENJZ_HOST_MODULES;
function compiler() {
    if (modules) return require(path.join(modules,'studio-environments.js')).rustTools().rustc;
    const dirs = [...(process.env.PATH||'').split(path.delimiter),path.join(require('os').homedir(),'.cargo','bin')];
    const tool = dirs.filter(d=>path.isAbsolute(d)).map(d=>path.join(d,'rustc'+suffix)).find(p=>fs.existsSync(p));
    if (!tool) throw Error('未发现 rustc，请先配置 Rust 工具链并重启三人聚智。');
    return tool;
}
function invoke(cmd,args,input,signal,here,strict=false) {
    return new Promise((resolve,reject)=>{
        const child = execFile(cmd,args,{cwd:here,windowsHide:true,shell:false,timeout:60000,maxBuffer:1024*1024,signal},
            (error,out,err)=>error?reject(Error(strict?'Rust 程序退出异常。':err||error.message)):resolve(strict?out:out+err));
        child.stdin?.on('error',()=>{});
        child.stdin?.end(input);
    });
}
async function run(source,input,signal,progress,here=programDir,strict=false) {
    const file = path.join(here,'main.rs');
    const cache = path.join(here,'.runtime');
    const exe = path.join(cache,'program'+suffix);
    const receipt = path.join(cache,'build.json');
    if (!fs.lstatSync(file).isFile() || fs.readFileSync(file,'utf8')!==source) throw Error('源码已变化，请重新打开并检查。');
    const root=process.env.SANRENJZ_ENV_ROOT;
    if (root && modules) {
        const deps=require(path.join(modules,'plugin-dependencies.js'));
        const id='tools:'+path.basename(here);
        if (deps.current(root,id)) {
            progress('正在使用此插件的 Cargo 依赖离线编译…');
            const built=await deps.buildRust(root,id,source,signal);
            try {
                signal.throwIfAborted();
                progress('正在运行…');
                return await invoke(built,[],input,signal,here,strict);
            } finally {fs.rmSync(path.dirname(built),{recursive:true,force:true,maxRetries:3});}
        }
    }
    if (!fs.existsSync(cache)) fs.mkdirSync(cache);
    if (!fs.lstatSync(cache).isDirectory()) throw Error('缓存目录不可用。');
    for (const p of [exe,receipt]) if (fs.existsSync(p) && !fs.lstatSync(p).isFile()) throw Error('缓存路径异常。');
    const tool = compiler();
    const key = hash(source+'\0'+await invoke(tool,['-vV'],'',signal,here));
    let saved;
    try { saved=JSON.parse(fs.readFileSync(receipt,'utf8')); } catch {}
    if (saved?.key!==key || !fs.existsSync(exe) || saved.digest!==hash(fs.readFileSync(exe))) {
        progress('正在编译…');
        const temp=fs.mkdtempSync(path.join(cache,'build-'));
        try {
            const target=path.join(temp,'program'+suffix);
            await invoke(tool,['--edition=2021','-O','--crate-name','studio_tool','-','-o',target],source,signal,here);
            fs.renameSync(target,exe);
            fs.writeFileSync(receipt,JSON.stringify({key,digest:hash(fs.readFileSync(exe))}));
        } finally { fs.rmSync(temp,{recursive:true,force:true}); }
    }
    signal.throwIfAborted();
    progress('正在运行…');
    return invoke(exe,[],input,signal,here,strict);
}
if (typeof window==='undefined') module.exports={run,compiler};
else {
    window.exports={main:{mode:'none',args:{enter(){},search(a,b,setList){setList([])},select(){}}}};
    let task;
    window.addEventListener('unload',()=>task?.abort());
    window.addEventListener('DOMContentLoaded',()=>{
        const el=id=>document.getElementById(id);
        const show=text=>{el('output').textContent=text;};
        const source=fs.readFileSync(file,'utf8');
        el('source').textContent=source;
        el('stop').onclick=()=>task?.abort();
        el('start').onclick=async()=>{
            if (task) return;
            task=new AbortController();
            el('start').disabled=true; el('stop').disabled=false;
            try { show(await run(source,el('input').value,task.signal,show)||'运行完成，无输出。'); }
            catch (error) { show(task.signal.aborted?'已停止':error.message); }
            finally { task=null;el('start').disabled=false;el('stop').disabled=true; }
        };
    });
}
