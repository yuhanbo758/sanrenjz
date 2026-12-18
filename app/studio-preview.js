'use strict';
const fs=require('fs');
const path=require('path');
const {randomUUID}=require('crypto');
const {spawn}=require('child_process');
const parts=require('./studio-files');
const {toolPage}=require('./studio-plugins');

function createPreview() {
    let current;
    function close(token) {
        if (!current||token&&token!==current.token) return;
        const {win}=current;
        current=null;
        if (!win.isDestroyed()) win.destroy();
    }
    async function open(draft,token,live=false) {
        const {BrowserWindow}=require('electron');
        // 原生插件只预览入口的内联内容，不能在预览中加载宿主桥或原有 preload。
        const html=toolPage(draft.source,draft.files);
        const url='data:text/html;charset=utf-8;base64,'+Buffer.from(html).toString('base64');
        const bounds=current?.win.getBounds()||{width:780,height:580};
        // 连续输入只刷新同一编辑会话的隔离窗口，避免每个按键都创建一个新的 Session。
        const reuse=live&&current?.token===token;
        if (!reuse) close();
        const win=reuse?current.win:new BrowserWindow({...bounds,show:false,autoHideMenuBar:true,
            title:'预览 · '+draft.name+' · 第 '+draft.round+' 稿'+(draft.kind==='page'?'（仅内联内容）':''),
            webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,
                partition:'studio-preview-'+randomUUID(),backgroundThrottling:false}});
        const load=current={win,token,url,sheets:require('./studio-tables').enabled(draft.source)};
        const wc=win.webContents;
        if (live) win.setTitle('实时预览 · '+draft.name);
        if (!reuse) setup();
        function setup() {
            const session=wc.session;
            win.once('closed',()=>{
                session.webRequest.onBeforeRequest(null);
                if (current?.win===win) current=null;
            });
            win.setMenu(null);
            wc.session.setPermissionRequestHandler((_w,_p,respond)=>respond(false));
            wc.session.setPermissionCheckHandler(()=>false);
            wc.session.on('will-download',(e,item)=>{
                if (!current?.sheets||!item.getURL().startsWith('blob:null/')||!/^合并结果\.(csv|xlsx)$/.test(item.getFilename())) e.preventDefault();
            });
            wc.session.webRequest.onBeforeRequest((r,done)=>done({cancel:r.url!==current?.url&&!r.url.startsWith('data:image/')}));
            wc.setWindowOpenHandler(()=>({action:'deny'}));
            wc.on('will-navigate',e=>e.preventDefault());
            win.on('unresponsive',()=>{if (win===current?.win) close(token);});
        }
        const timeout=setTimeout(()=>{if (current===load) close(token);},15000);
        try {
            await win.loadURL(url);
            if (current!==load) return {stale:true};
            if (win.isDestroyed()) throw Error();
            if (!reuse&&process.env.SANRENJZ_ACCEPTANCE!=='1') win.showInactive();
            return {opened:true};
        } catch {
            if (current!==load) return {stale:true};
            close(token);
            throw Error('无法打开界面预览，请检查页面脚本。');
        } finally {clearTimeout(timeout);}
    }
    return {open,close,active:token=>!!token&&current?.token===token};
}

async function pythonPreview(draft,host,signal) {
    const id=draft.id||draft.runtimeId;
    const runtime=await (id&&host.python?.resolveRuntime?host.python.resolveRuntime(id):host.environment.resolve());
    signal.throwIfAborted();
    const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-tk-'));
    try {
        fs.writeFileSync(path.join(root,'main.py'),draft.source);
        parts.write(root,draft.files);
        const boot='import runpy,sys,os\nsys.path.insert(0,os.getcwd())\nrunpy.run_path("main.py",run_name="__main__")';
        // 保留真实 Tk 事件循环。进程完全退出后再释放副本，避免中止时遗留被占用的文件。
        return await new Promise((resolve,reject)=>{
            const proc=spawn(runtime.executable,['-I','-B','-X','utf8','-c',boot],
                {cwd:root,env:runtime.env,windowsHide:true,shell:false,stdio:['ignore','ignore','pipe']});
            let errors='',failed=false,timedOut=false;
            proc.on('error',()=>{failed=true;});
            proc.stderr.setEncoding('utf8').on('data',v=>{errors=(errors+v).slice(-8192);});
            const stop=()=>proc.kill();
            signal.addEventListener('abort',stop,{once:true});
            const timer=setTimeout(()=>{timedOut=true;stop();},300000);
            proc.once('close',code=>{
                clearTimeout(timer);
                signal.removeEventListener('abort',stop);
                if (signal.aborted) return resolve({canceled:true});
                if (timedOut) return reject(Error('预览已达到 5 分钟时限。'));
                if (failed||code!==0||errors.includes('Exception in Tkinter callback')) {
                    const type=errors.match(/^[\w.]+(?:Error|Exception)\b/gm)?.at(-1)||'启动失败';
                    const line=[...errors.matchAll(/File "[^"]*?(\w+\.py)", line (\d+)/g)].at(-1);
                    return reject(Error('Python 预览 · '+type+(line?' · '+line[1]+' 第 '+line[2]+' 行':'')));
                }
                resolve({finished:true});
            });
        });
    } finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
}
module.exports={createPreview,pythonPreview};
