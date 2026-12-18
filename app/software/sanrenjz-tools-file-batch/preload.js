const { contextBridge, ipcRenderer, webUtils } = require('electron');
const { createToolRuntime, disposeToolRuntime } = require('../../plugin_runtime/tool-runtime');
const batch = require('./batch-service');
const PLUGIN_NAME="文件批处理中心", TOOLS=["batch-renamer","file-checksum"];
const core=createToolRuntime({pluginName:PLUGIN_NAME,defaultTool:TOOLS[0],allowedTools:TOOLS});
let records,warning='',writing=false;
async function readJournal(){
  if (!records) {
    try {
      const value=await ipcRenderer.invoke('batch:journal');
      if (!Array.isArray(value)||!value.every(r=>Array.isArray(r.rows)&&r.rows.length)) throw Error();
      records=value;
    } catch {records=[];warning='本地加密记录不可用，仅在当前插件窗口保留撤销记录。';}
  }
  return records;
}
async function saveJournal(next){
  if (!warning) await ipcRenderer.invoke('batch:journal',next);
  records=next;
}
async function update(plan,id){
  if (writing) throw Error('正在执行，请稍候。');
  writing=true;
  try {
    const previous=await readJournal();
    if (id) {
      const record=previous.find(r=>r.id===id);
      if (!record) throw Error('撤销记录已过期。');
      const count=batch.executeRename(batch.reversePlan(record));
      try {await saveJournal(previous.filter(r=>r!==record));}
      catch {return {count,warning:'已恢复原名，但记录未能移除，请勿重复执行。'};}
      return {count,warning};
    }
    // 预先保存反向映射，改名完成后立即关闭窗口也能找回。
    const entry=batch.receipt(plan);
    await saveJournal([entry,...previous].slice(0,5));
    try {return {count:batch.executeRename(plan),warning};}
    catch(error){
      try {await saveJournal(previous);} catch {throw Error(error.message+'，请检查恢复记录。');}
      throw error;
    }
  } finally {writing=false;}
}
const api={...core,batch:{
  droppedPaths:files=>Array.from(files||[],file=>webUtils?.getPathForFile?.(file)||file.path||'').filter(Boolean),
  collect:(paths,recursive)=>batch.collect(paths,recursive),
  planRename:(files,options)=>batch.planRename(files,options),
  executeRename:plan=>update(plan),
  history:async()=>{
    const items=(await readJournal()).map(({id,time,rows})=>({id,time,count:rows.length,first:rows[0].to}));
    return {items,notice:warning};
  },
  previewUndo:async id=>{
    const r=(await readJournal()).find(r=>r.id===id);
    if (!r) throw Error('记录已过期。');
    return r.rows.map(({from,to})=>({from:to,to:from}));
  },
  undo:id=>update(null,id),
  clearHistory:async()=>{if (writing) throw Error('请等待改名完成。');await readJournal();await saveJournal([]);},
  checksum:files=>batch.checksum(files)
},migrateLegacy:async()=>{const done=await core.storage.get('migration-v1');if(done)return done;const names=['批量重命名','文件校验器'], keys=['state','settings','data','items','history','notes','tasks','habits','projects'];const snapshot={schemaVersion:1,migratedAt:new Date().toISOString(),sources:{}};for(const name of names){for(const key of keys){const value=await ipcRenderer.invoke('plugin-storage-get-async',name,key);if(value!==null&&value!==undefined)(snapshot.sources[name]||={})[key]=value;}}await core.storage.set('migration-v1',snapshot);return snapshot;}};
try{contextBridge.exposeInMainWorld('pluginAPI',api)}catch(_){window.pluginAPI=api}
function dispatch(toolId,action){window.dispatchEvent(new CustomEvent('plugin-enter',{detail:{toolId,action:action||{}}}));}
window.exports={'plugin-market-batch-renamer':{mode:'none',args:{enter:action=>dispatch('batch-renamer',action),search:(_a,_w,setList)=>setList([]),select:()=>{}}},
'plugin-market-file-checksum':{mode:'none',args:{enter:action=>dispatch('file-checksum',action),search:(_a,_w,setList)=>setList([]),select:()=>{}}}};
window.addEventListener('beforeunload',disposeToolRuntime);
