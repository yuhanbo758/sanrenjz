'use strict';
const fs=require('fs');
const path=require('path');
const {createHash,randomUUID}=require('crypto');
const exec=require('util').promisify(require('child_process').execFile);
const hash=data=>createHash('sha256').update(data).digest('hex');
const win=process.platform==='win32', ext=win?'.exe':'';
const rootFor=userData=>path.join(userData,'plugin-environments');
const store=(root,id)=>path.join(root,hash(id).slice(0,24));
function read(dir) {
    const file=path.join(dir,'active.json');
    if (!fs.existsSync(file)) return null;
    if (!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(file).isFile()) throw Error('环境目录异常。');
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if (!data||typeof data!=='object'||Array.isArray(data)) throw Error('环境记录已损坏。');
    return data;
}
// venv 内的脚本使用绝对路径，不能移动。新环境在最终位置准备好后才切换指针。
function activate(dir,state) {
    fs.mkdirSync(dir,{recursive:true});
    if (!fs.lstatSync(dir).isDirectory()) throw Error('环境目录异常。');
    const tmp=path.join(dir,randomUUID());
    fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx',mode:0o600});
    try {fs.renameSync(tmp,path.join(dir,'active.json'));}
    finally {fs.rmSync(tmp,{force:true});}
}
async function command(tool,args,cwd,signal,env=process.env) {
    try {
        const r=await exec(tool,args,{cwd,env,signal,windowsHide:true,timeout:600000,maxBuffer:4*1024*1024});
        return r.stdout.trim();
    } catch(e) {
        if (signal?.aborted) throw Error('已停止。');
        const detail=(e.stderr||e.stdout||e.code||'').toString().trim().split(/\r?\n/).filter(x=>/^error|^错误/i.test(x))[0];
        throw Error(path.basename(tool)+' 操作失败。'+(detail||e.code||'请检查网络或运行环境。').toString().replace(/https?:\/\/\S+/g,'[地址]').slice(0,260));
    }
}
function systemRust() {
    const dirs=[...(process.env.PATH||'').split(path.delimiter),path.join(require('os').homedir(),'.cargo','bin')];
    return dirs.filter(d=>path.isAbsolute(d)).map(d=>path.join(d,'rustc'+ext)).find(p=>fs.existsSync(p));
}
function rustTools(root=process.env.SANRENJZ_ENV_ROOT) {
    const state=root&&read(path.join(root,'rust'));
    const rustc=state?.bin?path.join(state.bin,'rustc'+ext):systemRust();
    if (!rustc||!fs.existsSync(rustc)) throw Error('请在 Rust 程序 → Rust 环境中安装或选择可用工具链。');
    return {rustc,cargo:path.join(path.dirname(rustc),'cargo'+ext),mode:state?.mode||'system'};
}
async function probe(tools,signal) {
    const cwd=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-rust-'));
    try {
        const version=await command(tools.rustc,['--version'],cwd,signal);
        if (!/^rustc \d/.test(version)) throw Error('无法识别 Rust 编译器。');
        const cargoVersion=await command(tools.cargo,['--version'],cwd,signal).catch(()=>'');
        fs.writeFileSync(path.join(cwd,'probe.rs'),'fn main() {}');
        let issue='';
        try {await command(tools.rustc,['probe.rs'],cwd,signal);}
        catch {issue=win?'链接失败，请检查 Visual Studio C++ 生成工具及 Windows SDK。':'链接失败，请检查系统 C 链接器。';}
        signal?.throwIfAborted();
        return {...tools,version,cargoVersion,issue};
    } finally {fs.rmSync(cwd,{recursive:true,force:true});}
}
function target() {
    const arch={x64:'x86_64',arm64:'aarch64'}[process.arch];
    const os={win32:'pc-windows-msvc',linux:'unknown-linux-gnu',darwin:'apple-darwin'}[process.platform];
    if (!arch||!os) throw Error('当前平台请手动选择工具链。');
    return arch+'-'+os;
}
async function download(url,max,signal) {
    // Electron 25 的 Node 尚无 AbortSignal.any，同时处理取消和网络超时。
    signal.throwIfAborted();
    const controller=new AbortController(),cancel=()=>controller.abort();
    const timeout=setTimeout(cancel,120000);
    signal.addEventListener('abort',cancel,{once:true});
    try {
        const response=await fetch(url,{redirect:'error',signal:controller.signal});
        if (!response.ok) throw Error('下载 Rust 安装器失败 '+response.status);
        const chunks=[];
        for await(const chunk of response.body) {
            max-=chunk.length;
            if (max<0) throw Error('安装器大小异常。');
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort',cancel);
    }
}
async function installRust(root,parent,signal,progress) {
    const triple=target(), url='https://static.rust-lang.org/rustup/dist/'+triple+'/rustup-init'+ext;
    progress('正在下载并校验官方 rustup 安装器…');
    const expected=(await download(url+'.sha256',1024,signal)).toString().trim().split(/\s/)[0];
    const bytes=await download(url,48000000,signal);
    if (hash(bytes)!==expected) throw Error('Rust 安装器校验失败，已中止。');
    fs.mkdirSync(parent,{recursive:true});
    const dir=fs.mkdtempSync(path.join(parent,'sjz-rust-'));
    const installer=path.join(dir,'rustup-init'+ext);
    try {
        fs.writeFileSync(installer,bytes,{flag:'wx',mode:0o700});
        const home=path.join(dir,'rustup');
        const env={...process.env,RUSTUP_HOME:home,CARGO_HOME:path.join(dir,'cargo'),RUSTUP_INIT_SKIP_PATH_CHECK:'yes',
            RUSTUP_INIT_SKIP_MSVC_CHECK:'yes',RUSTUP_DIST_SERVER:'https://static.rust-lang.org',RUSTUP_UPDATE_ROOT:'https://static.rust-lang.org/rustup'};
        progress('正在安装稳定版 rustc、Cargo 和标准库…');
        await command(installer,['-y','--no-modify-path','--profile','minimal','--default-host',triple,'--default-toolchain','stable'],dir,signal,env);
        progress('正在验证编译和链接…');
        const bin=path.join(home,'toolchains','stable-'+triple,'bin');
        return await selectRust(root,{mode:'managed',bin},signal);
    } catch(e) {fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});throw e;}
    finally {fs.rmSync(installer,{force:true});}
}
async function selectRust(root,state,signal) {
    const rustc=state.bin?path.join(state.bin,'rustc'+ext):systemRust();
    if (!rustc) throw Error('未检测到系统 Rust。');
    const info=await probe({mode:state.mode,rustc,cargo:path.join(path.dirname(rustc),'cargo'+ext)},signal);
    if (info.issue||!info.cargoVersion) throw Error(info.issue||'缺少 Cargo。');
    const dir=path.join(root,'rust');
    const previous=read(dir);
    activate(dir,{...state,managed:state.mode==='managed'?state.bin:previous?.managed});
    return info;
}
module.exports={installRust,selectRust,rustTools,probe,command,read,activate,store,rootFor};
