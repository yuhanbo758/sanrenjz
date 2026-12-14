'use strict';
const fs=require('fs');
const path=require('path');
const {createHash,randomUUID}=require('crypto');
const {assertPluginAvailable}=require('./plugin-uninstall');
const hash=v=>createHash('sha256').update(v).digest('hex');
const encode=html=>html.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const decode=html=>html.replaceAll('&gt;','>').replaceAll('&lt;','<').replaceAll('&quot;','"').replaceAll('&amp;','&');

// 旧版工作室把源码嵌在受限 iframe 内。编辑时只替换该字段，保留可信外壳和 preload。
function embedded(html) {
    const start=html.indexOf('srcdoc="<meta http-equiv=');
    const boundary=html.indexOf('>',start);
    const end=html.indexOf('"></iframe>',boundary);
    if (start<0||boundary<0||end<0) throw Error('此页面没有兼容的工作室外壳。');
    return {source:decode(html.slice(boundary+1,end)),render:s=>html.slice(0,boundary+1)+encode(s)+html.slice(end)};
}

function editable(item) {
    if (item.engine==='python') return /\.pyw?$/i.test(item.path)?'python':null;
    if (item.studioKind==='rust') return 'rust';
    if (item.studioKind==='tools') return 'tools';
    return item.engine==='tools' && item.main==='index.html'?'page':null;
}

function createRevisions({host,manager,backups}) {
    const locks=new Set();
    const record=id=>path.join(backups,hash(id)+'.json');
    async function list() {
        return (await host.list(false)).filter(editable).map(p=>({
            id:p.id,name:p.name,kind:editable(p),sample:!!require('./workflow-protocol').adapter(p),undo:!!backups&&fs.existsSync(record(p.id))
        }));
    }
    async function read(id) {
        const p=(await host.list(false)).find(item=>item.id===id);
        const kind=p&&editable(p);
        if (!kind) throw Error('请重新选择支持修改的插件。');
        const root=kind==='python'?host.python.pluginDir:manager().pluginDir;
        const folder=kind==='python'?p.folderPath:p.path;
        const file=kind==='python'?p.path:path.join(folder,kind==='rust'?'main.rs':'index.html');
        const rel=path.relative(root,file);
        const stable=kind==='python'?'python:'+rel.split(path.sep).join('/'):'tools:'+path.basename(folder);
        const parts=rel.split(path.sep);
        if (stable!==id || path.isAbsolute(rel)||parts.includes('..')||parts.length>2 ||
            parts.some((_,i)=>fs.lstatSync(path.join(root,...parts.slice(0,i+1))).isSymbolicLink())) throw Error('插件目录或入口已变化。');
        assertPluginAvailable(file);
        const stat=fs.lstatSync(file);
        if (!stat.isFile()||stat.size>512000) throw Error('仅支持小型单文件入口。');
        const bytes=fs.readFileSync(file);
        const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
        const {source,render}=kind==='tools'?embedded(raw):{source:raw,render:s=>s};
        if (source.length>120000) throw Error('源码过长，暂不支持在线修改。');
        return {id,kind,name:p.name,source,render,file,raw,mode:stat.mode,digest:hash(bytes)};
    }
    function checkIdle(target) {
        const {id,name,kind}=target;
        if (kind==='python'?host.python.running.has(id)||host.python.pending.has(id):
            manager().pluginWindows.has(name)||manager().pluginProcesses.has(name))
            throw Error('请先关闭正在运行的插件。');
    }
    function load(id) {
        const file=record(id);
        if (!fs.existsSync(file)) return {versions:[]};
        const stat=fs.lstatSync(file);
        if (!stat.isFile()||stat.size>64000000) throw Error('备份不可用。');
        const saved=JSON.parse(fs.readFileSync(file,'utf8'));
        // 兼容最初的单步撤销文件。只有下一次成功更新才升级格式。
        const versions=saved.versions??[{key:saved.before,raw:saved.raw,time:stat.mtimeMs}];
        if (saved.id!==id||!Array.isArray(versions)||!versions.length||versions.length>20||
            versions.some(v=>typeof v.raw!=='string'||hash(v.raw)!==v.key||!Number.isFinite(v.time)))
            throw Error('备份校验失败，已保留原记录。');
        return {versions,after:saved.after};
    }
    async function history(id,key) {
        const p=await read(id);
        const {versions}=load(id);
        const result={digest:p.digest,versions:versions.map(({key,time,raw})=>({key,time,size:Buffer.byteLength(raw)}))};
        if (key) {
            const v=versions.find(v=>v.key===key);
            if (!v) throw Error('此版本已失效，请刷新。');
            result.source=p.kind==='tools'?embedded(v.raw).source:v.raw;
            result.current=p.source;
        }
        return result;
    }
    async function replace(id,digest,source,undo=false) {
        if (locks.has(id)) throw Error('该插件正在更新。');
        locks.add(id);
        try {
            const current=await read(id);
            checkIdle(current);
            if (digest!==current.digest) throw Error('源码已改变，请重新生成修改方案。');
            const next=undo?source:current.render(source);
            if (Buffer.byteLength(next)>512000) throw Error('更新后的入口文件过大。');
            if (next===current.raw) throw Error('源码没有变化。');
            if (!backups) throw Error('备份目录不可用。');
            fs.mkdirSync(backups,{recursive:true});
            if (!fs.lstatSync(backups).isDirectory()) throw Error('备份目录不可用。');
            const backup=record(id),temp=backup+'.'+randomUUID();
            const staged=path.join(path.dirname(current.file),'.studio-'+randomUUID()+'.tmp');
            try {
                fs.writeFileSync(staged,next,{flag:'wx',mode:current.mode});
                const {versions}=load(id);
                const previous={key:current.digest,time:Date.now(),raw:current.raw};
                const saved=[previous,...versions.filter(v=>v.key!==current.digest)].slice(0,20);
                fs.writeFileSync(temp,JSON.stringify({id,after:hash(next),versions:saved}),{flag:'wx',mode:0o600});
                // 同目录原子替换。只写入口，不触碰用户配置、清单、其他文件及 .runtime。
                if (hash(fs.readFileSync(current.file))!==digest) throw Error('源码已改变。');
                const old=fs.existsSync(backup)?fs.readFileSync(backup):null;
                fs.renameSync(temp,backup);
                try { fs.renameSync(staged,current.file); }
                catch(e) {
                    if (!old) fs.unlinkSync(backup);
                    else {fs.writeFileSync(temp,old,{flag:'wx',mode:0o600});fs.renameSync(temp,backup);}
                    throw e;
                }
            } finally {
                for (const f of [temp,staged]) if (fs.existsSync(f)) fs.unlinkSync(f);
            }
            return {id,folder:path.dirname(current.file),updated:true,digest:hash(next)};
        } finally {locks.delete(id);}
    }
    async function restore(id,key,digest) {
        const {versions,after}=load(id);
        const v=key?versions.find(v=>v.key===key):versions[0];
        if (!v) throw Error('备份不可用。');
        return replace(id,key?digest:after,v.raw,true);
    }
    return {list,read,replace,restore,history};
}

// 既有原生页面只接受唯一定位的局部替换，不能由模型指定文件名或重建整套插件。
function patchPage(source,changes) {
    if (!Array.isArray(changes)||!changes.length||changes.length>16) throw Error('请返回 1 到 16 项局部修改。');
    const ranges=changes.map(({from,to})=>{
        if (typeof from!=='string'||!from||typeof to!=='string'||to.length>12000) throw Error('替换内容无效。');
        const start=source.indexOf(from);
        if (start<0||start!==source.lastIndexOf(from)) throw Error('原文片段未能唯一匹配，请补充上下文。');
        if (/<\/?(?:script|iframe|webview|object|embed|base|meta|link)\b|\bon\w+\s*=|\b(?:require|import|eval|fetch|open|Function|ipcRenderer|process|globalThis|XMLHttpRequest|WebSocket|location|child_process|electron|shell|__dirname|Buffer)\b|javascript:|https?:/i.test(to))
            throw Error('请只修改界面与本地计算，不要更改脚本加载或系统接口。');
        return {start,end:start+from.length,to};
    }).sort((a,b)=>b.start-a.start);
    let last=source.length;
    for (const {start,end,to} of ranges) {
        if (end>last) throw Error('修改范围重叠。');
        source=source.slice(0,start)+to+source.slice(end);
        last=start;
    }
    if (source.length>120000 || !source.trim()) throw Error('页面长度无效。');
    return source;
}
module.exports={encode,embedded,createRevisions,patchPage};
