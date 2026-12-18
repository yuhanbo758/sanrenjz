'use strict';
const fs=require('fs');
const path=require('path');
const {randomUUID}=require('crypto');

// 模型上下文和最近一稿由主进程取出并加密，渲染端不能提供可安装的源码快照。
function createProjects({root,storage,plugins}) {
    const valid=id=>typeof id==='string'&&/^[0-9a-f]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
    function file(id) {
        if (!valid(id)) throw Error('无效的项目编号。');
        return path.join(root,id+'.sjz');
    }
    function read(id) {
        const target=file(id),s=fs.lstatSync(target);
        if (!s.isFile()||s.size>5000000) throw Error('项目记录异常。');
        const data=JSON.parse(storage.decryptString(fs.readFileSync(target)));
        if (data.id!==id||data.schema!==1) throw Error('项目版本不兼容。');
        return data;
    }
    function save(data) {
        const target=file(data.id),tmp=target+'.'+randomUUID();
        data.revision=randomUUID();
        data.time=Date.now();
        const bytes=storage.encryptString(JSON.stringify(data));
        if (bytes.length>5000000) throw Error('项目过大，请开启新对话。');
        try {
            fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});
            fs.renameSync(tmp,target);
        } finally {fs.rmSync(tmp,{force:true});}
        return meta(data);
    }
    function meta({id,title,time,revision,engine,route,state,context}) {
        const draft=context?.draft;
        const report=state?.report||'';
        const failed=!!(draft?.check?.blocked||draft?.check?.error||state?.feedback||/^×/m.test(report));
        return {id,title,time,revision,engine,route,target:state?.target,kind:draft?.kind||state?.mode,
            name:draft?.name,round:draft?.round,designed:!!draft?.design,failed,
            passed:!failed&&/^✓/m.test(report),cases:state?.cases?.split(/\r?\n/).filter(Boolean).length||0};
    }
    function handle(op,r) {
        if (!storage?.isEncryptionAvailable()||(process.platform==='linux'&&storage.getSelectedStorageBackend?.()==='basic_text'))
            throw Error('系统加密暂不可用，本次对话只在内存中保留。');
        fs.mkdirSync(root,{recursive:true,mode:0o700});
        if (!fs.lstatSync(root).isDirectory()) throw Error('项目目录异常。');
        const files=fs.readdirSync(root).filter(n=>n.endsWith('.sjz')&&valid(n.slice(0,-4)));
        if (op==='draft-project-list') {
            const items=[];
            let unreadable=0;
            for (const name of files) {
                try {
                    const p=read(name.slice(0,-4));
                    if (p.engine===r.engine&&p.route===r.route) items.push(meta(p));
                } catch {unreadable++;}
            }
            return {items:items.sort((a,b)=>b.time-a.time),unreadable};
        }
        const previous=r.project?read(r.project):null;
        if (previous&&(previous.engine!==r.engine||previous.route!==r.route)) throw Error('请先切回项目使用的模型。');
        if (op==='draft-project-open'&&previous) {
            const {state,context}=previous;
            return {...meta(previous),state,draft:plugins.resume(context,state.target)};
        }
        if (previous&&previous.revision!==r.revision) throw Error('项目已变化，请重新打开。');
        if (op==='draft-project-delete'&&previous) {
            fs.unlinkSync(file(previous.id));
            plugins.clear();
            return {deleted:true};
        }
        const title=String(r.title||'').trim().slice(0,48);
        if (op==='draft-project-rename'&&previous&&title) return save({...previous,title});
        if (op!=='draft-project-save'||!r.route||!r.state||!Array.isArray(r.state.turns)) throw Error('无法保存此项目。');
        if (!previous&&files.length>=80) throw Error('已有 80 个项目，请先删除不需要的记录。');
        if (Buffer.byteLength(JSON.stringify(r.state))>2500000) throw Error('对话过长，请开始新项目。');
        const context=plugins.snapshot(r.token,r.state.target);
        const session=context.draft?.context||context.thread;
        if (session&&(session.engine!==r.engine||session.route!==r.route)) throw Error('模型已变更，未保存到其他项目。');
        return save({schema:1,id:previous?.id||randomUUID(),title:previous?.title||title||'新项目',
            engine:r.engine,route:r.route,state:r.state,context});
    }
    return {handle};
}
module.exports={createProjects};
