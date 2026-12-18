'use strict';
const fs=require('fs');
const path=require('path');
const {randomUUID,createHash}=require('crypto');
const {zipSync,unzipSync}=require('fflate');
const deps=require('./plugin-dependencies');

function sharedSpec(folder,kind) {
    const file=path.join(folder,'sjz-dependencies.txt');
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat) return [];
    if (!stat.isFile()||stat.size>4000) throw Error('随包依赖清单异常。');
    return deps.packages(kind,fs.readFileSync(file,'utf8'));
}

async function exportZip({plugins,host,dialog,window,confirm},request) {
    const {token,id,digest}=request;
    const p=token?plugins.draft(token):await plugins.preview(id);
    if (!p||!token&&digest!==p.digest||p.id&&(await plugins.preview(p.id)).digest!==p.digest) throw Error('草稿或源码已变化，请重新打开。');
    if (p.check?.blocked||p.check?.error||!['tools','rust','python'].includes(p.kind)) throw Error('只支持通过检查的工作室插件或明文程序。');
    const runtime=p.id||p.runtimeId;
    const existing=p.id&&(await host.list(false)).find(row=>row.id===p.id);
    if (p.id&&!existing) throw Error('插件已移除。');
    const slug=runtime?.split(':')[1]?.split('/')[0];
    const data={...p,keywords:p.keywords||[],description:p.description||existing?.description||'本地创建的程序',
        slug:/^studio-[a-f0-9-]{36}$/.test(slug)?slug:'studio-'+randomUUID()};
    let list=[];
    if (p.kind!=='tools') {
        const active=runtime&&host.python?.userData&&deps.current(path.join(host.python.userData,'plugin-environments'),runtime);
        if (active) list=deps.packages(p.kind,active.list.join('\n'));
        else if (existing&&!existing.standalone) {
            list=sharedSpec(existing.folderPath||existing.path,p.kind);
            if (!list.length&&existing.requirementsPath) {
                const stat=fs.lstatSync(existing.requirementsPath);
                if (!stat.isFile()||stat.size>4000) throw Error('依赖文件异常或超过 4000 字节。');
                list=deps.packages(p.kind,fs.readFileSync(existing.requirementsPath,'utf8'));
            }
        }
    }
    if (!await confirm('导出“'+p.name+'”的源码 ZIP？','仅包含入口、工作室辅助模块、标准模板和依赖清单。请先核对源码中的敏感信息。其他本地资源、配置和环境不会复制。'+
        (list.length?'\n随包依赖（需另行安装）\n'+list.join('\n'):''),'选择保存位置')) return {canceled:true};
    const choice=await dialog.showSaveDialog(window(),{title:'导出插件 ZIP',defaultPath:p.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')+'.zip',filters:[{name:'插件 ZIP',extensions:['zip']}]});
    if (choice.canceled||!choice.filePath) return {canceled:true};
    const out=choice.filePath;
    if (path.extname(out).toLowerCase()!=='.zip') throw Error('请选择 .zip 文件。');
    // 只遍历宿主新建的目录，绝不遍历已安装插件的业务目录。
    return plugins.withPackage(data,token,({folder})=>{
        const files=Object.create(null);
        if (list.length) fs.writeFileSync(path.join(folder,'sjz-dependencies.txt'),list.join('\n'));
        function collect(dir,root) {
            for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
                const file=path.join(dir,entry.name),name=root+'/'+entry.name;
                if (entry.isDirectory()&&entry.name==='sjz_parts') collect(file,name);
                else if (entry.isFile()) files[name]=fs.readFileSync(file);
                else throw Error('导出内容异常。');
            }
        }
        collect(folder,data.slug);
        const bytes=zipSync(files,{level:6}),tmp=out+'.'+randomUUID()+'.tmp';
        try {
            fs.writeFileSync(tmp,bytes,{flag:'wx'});
            const readback=fs.readFileSync(tmp),check=unzipSync(readback);
            if (Object.keys(check).length!==Object.keys(files).length||Object.keys(files).some(k=>!files[k].equals(check[k]))) throw Error('导出校验失败。');
            fs.renameSync(tmp,out);
            return {path:out,count:Object.keys(files).length,sha256:createHash('sha256').update(readback).digest('hex')};
        } finally {fs.rmSync(tmp,{force:true});}
    });
}
module.exports={exportZip,sharedSpec};
