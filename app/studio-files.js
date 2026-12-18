'use strict';
const fs=require('fs');
const path=require('path');
const {createHash,randomUUID}=require('crypto');
const types={tools:['js','css'],rust:['rs'],python:['py']};
const marker='<!--sjz:modules-->';
function normalize(kind,files=[]) {
    if (!Array.isArray(files)||files.length>8) throw Error('最多支持 8 个辅助文件。');
    const seen=new Set();
    let size=0;
    return files.map(f=>{
        const name=f?.name,source=f?.source;
        if (typeof name!=='string'||!/^[a-z][a-z0-9_]{0,40}\.[a-z]+$/.test(name)||seen.has(name)||
            /^(con|aux|prn|nul|com\d|lpt\d|preload)\./.test(name)||!types[kind]?.includes(name.split('.')[1]))
            throw Error('辅助文件名无效，须使用小写英文、数字、下划线和对应的扩展名。');
        if (typeof source!=='string'||source.includes('\0')||!source.trim()||(size+=Buffer.byteLength(source))>96000)
            throw Error('辅助源码无效或总大小超过 96 KB。');
        seen.add(name);
        return {name,source};
    }).sort((a,b)=>a.name<b.name?-1:1);
}
function read(folder,kind) {
    const dir=path.join(folder,'sjz_parts');
    const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
    if (!stat) return [];
    if (!stat.isDirectory()) throw Error('辅助目录异常。');
    const names=fs.readdirSync(dir).filter(n=>n!=='__pycache__');
    if (names.length>9||!names.includes('.studio-v1')||!fs.lstatSync(path.join(dir,'.studio-v1')).isFile())
        throw Error('sjz_parts 不是工作室管理的目录，已保留原文件。');
    return normalize(kind,names.filter(n=>n!=='.studio-v1').map(name=>{
        const file=path.join(dir,name),s=fs.lstatSync(file);
        if (!s.isFile()||s.size>96000) throw Error('辅助文件过大或为链接。');
        return {name,source:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(fs.readFileSync(file))};
    }));
}
function write(folder,files=[]) {
    if (!files.length) return;
    const dir=path.join(folder,'sjz_parts');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'.studio-v1'),'1');
    for (const {name,source} of files) fs.writeFileSync(path.join(dir,name),source,{flag:'wx'});
}
function bundle(source,files=[]) {
    if (!files.length) return source;
    if (source.includes(marker)) throw Error('请勿在入口中写入宿主模块标记。');
    // iframe 维持原有离线策略，样式和脚本仅在沙箱内展开。
    const html=files.map(f=>f.name.endsWith('.js')?'<script>'+f.source+'\n</script>':'<style>'+f.source+'</style>').join('\n');
    return source+marker+html;
}
const main=source=>source.split(marker)[0];
const display=(source,files=[])=>source+files.map(f=>'\n\n── sjz_parts/'+f.name+' ──\n'+f.source).join('');
function digest(raw,files=[]) {
    const h=createHash('sha256').update(raw);
    if (files.length) h.update('\0').update(JSON.stringify(files));
    return h.digest('hex');
}
// 只暂存本次变更涉及的文件。写入失败时按逆序原位恢复，保留无法回滚的材料。
function swap(folder,oldFiles,newFiles,commit) {
    const dir=path.join(folder,'sjz_parts'),changes=[];
    const fresh=!fs.existsSync(dir)&&newFiles.length;
    try {
        if (fresh) write(folder,newFiles);
        else for (const name of new Set([...oldFiles,...newFiles].map(f=>f.name))) {
            const old=oldFiles.find(f=>f.name===name),next=newFiles.find(f=>f.name===name);
            if (old?.source===next?.source) continue;
            const file=path.join(dir,name),backup=path.join(folder,'.sjz-'+randomUUID());
            if (old) fs.renameSync(file,backup);
            changes.push({file,backup:old&&backup});
            if (next) fs.writeFileSync(file,next.source,{flag:'wx'});
        }
        commit();
    } catch(error) {
        if (fresh && fs.existsSync(dir)) fs.renameSync(dir,path.join(folder,'.sjz-failed-'+randomUUID()));
        for (const {file,backup} of changes.reverse()) {
            fs.rmSync(file,{force:true});
            if (backup) fs.renameSync(backup,file);
        }
        throw error;
    }
    for (const {backup} of changes) if (backup) try {fs.unlinkSync(backup);} catch {}
}
function instruction(kind) {
    const spec={
        rust:'files 至少含 mod.rs，入口用 mod sjz_parts; 和 sjz_parts::函数名。mod.rs 中导出 pub fn，可用 mod 引用同目录其他模块。只用安全标准库。',
        python:'辅助文件扩展名为 py，例如 calc.py。入口用 from sjz_parts.calc import transform。保留 Tkinter 和顶层 sjz_transform(text)；不得在导入时打开窗口。',
        tools:'辅助文件为 js 或 css。HTML 只写界面，不使用 src 或 link。宿主按文件名顺序在 HTML 后自动插入样式和脚本，JS 里定义 window.sjzTransform。'
    }[kind];
    return '\n本轮启用多文件项目，以下格式优先于上面的单文件输出规定。保留 name、description、keywords、source（主入口），必须额外返回 files 数组，每项仅含 name 和 source。至少一个，最多八个，完整返回所有仍需要的模块，不能省略已有模块。name 是以小写字母开头的文件名，只允许小写字母、数字和下划线加扩展名，不带路径。宿主放入 sjz_parts 子目录。'+spec;
}
module.exports={normalize,read,write,digest,swap,main,bundle,display,instruction};
