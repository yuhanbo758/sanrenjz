'use strict';
const fs=require('fs');
const path=require('path');
const {randomUUID}=require('crypto');
const {checkFiles}=require('./file-actions');

function stamp(file) {
    const stat=fs.lstatSync(file,{bigint:true});
    if (!stat.isFile()) throw Error('文件已移动或已失效。');
    return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

// 加密文件只保存声明式方案和进度。失败步骤的输入仅在本次进程中短暂保留。
function createActivity({backups,storage}) {
    const target=backups&&path.join(path.dirname(backups),'studio-runs.sjz');
    let items=[],persistent=false,warning='',loaded=false;
    const retries=new Map();
    function init() {
        if (loaded) return;
        loaded=true;
        try {
            if (!target||!storage?.isEncryptionAvailable()||storage.getSelectedStorageBackend?.()==='basic_text')
                throw Error();
            if (fs.existsSync(target)) {
                const stat=fs.lstatSync(target);
                if (!stat.isFile()||stat.size>5000000) throw Error();
                const data=JSON.parse(storage.decryptString(fs.readFileSync(target)));
                if (data.version!==1||!Array.isArray(data.items)||data.items.length>30||
                    data.items.some(r=>!r.id||!Array.isArray(r.flow?.steps)||!Array.isArray(r.labels))) throw Error();
                items=data.items;
            }
            persistent=true;
        } catch {warning='加密记录不可用。已有文件保持原样，新记录仅本次有效。';}
    }
    function save(next,strict=false) {
        if (persistent) {
            const tmp=target+'.'+randomUUID();
            try {
                const bytes=storage.encryptString(JSON.stringify({version:1,items:next}));
                if (bytes.length>5000000) throw Error();
                fs.writeFileSync(tmp,bytes,{mode:0o600,flag:'wx'});
                fs.renameSync(tmp,target);warning='';
            } catch {
                warning='未能保存操作记录，磁盘上的旧记录保持不变。';
                if (strict) throw Error(warning);
            } finally {try {fs.rmSync(tmp,{force:true});} catch {}}
        }
        items=next;
        for (const id of retries.keys()) if (!items.some(r=>r.id===id)) discard(id);
    }
    function discard(id) {
        clearTimeout(retries.get(id)?.timer);
        retries.delete(id);
    }
    async function run({flow,labels,paths,signal},execute) {
        init();
        const id=randomUUID(),time=Date.now();
        let checkpoint,done=0,state='完成';
        const record={id,time,flow,count:paths.length,labels:labels.map((label,i)=>
            /^(tools:|python:|file:|send:)/.test(flow.steps[i].id)?label+'（交接窗口或程序）':label)};
        try {
            const result=await execute((index,text,files)=>{
                done=index;
                checkpoint=null;
                if (text.length>20000) return;
                try {checkpoint={paths:files.slice(),text,stamps:files.map(stamp)};} catch {}
            });
            done=labels.length;
            if (/^(tools:|python:|file:|send:)/.test(flow.steps.at(-1)?.id)) state='已交接';
            return result;
        } catch(error) {
            state=signal.aborted?'已停止':'失败';
            if (checkpoint&&state==='失败') {
                if (retries.size>=5) discard(retries.keys().next().value);
                const timer=setTimeout(()=>discard(id),30*60*1000);
                timer.unref();
                retries.set(id,{...checkpoint,timer});
            }
            throw Error('第 '+(done+1)+' 步「'+labels[done]+'」'+state+' · '+error.message);
        } finally {
            save([{...record,state,done,duration:Date.now()-time},...items].slice(0,30));
        }
    }
    async function handle(op,{id}) {
        init();
        if (op==='flow-history') return {warning,items:items.map(({flow,...r})=>({...r,name:flow.name,retry:retries.has(r.id)}))};
        if (op==='flow-history-clear') {save([],true);return {};}
        const record=items.find(r=>r.id===id);
        if (!record) throw Error('这条记录已过期，请刷新。');
        if (op==='flow-history-delete') {save(items.filter(r=>r!==record),true);return {};}
        if (op==='flow-history-use') return {flow:record.flow};
        if (op!=='flow-history-retry') throw Error('未知历史操作。');
        const snapshot=retries.get(id);
        if (!snapshot) throw Error('重试输入已过期，请复用方案并重新提供材料。');
        const {paths,text,stamps}=snapshot;
        if (paths.length) await checkFiles(paths);
        if (paths.some((f,i)=>stamp(f)!==stamps[i])) throw Error('输入文件已变化，请重新选择文件。');
        return {flow:{...record.flow,steps:record.flow.steps.slice(record.done)},paths,text};
    }
    return {run,handle,close(){for (const id of retries.keys()) discard(id);}};
}
module.exports={createActivity};
