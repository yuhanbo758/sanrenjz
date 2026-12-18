'use strict';
const fs=require('fs');
const path=require('path');
const {randomUUID}=require('crypto');
const {checkFiles}=require('./file-actions');
const {command}=require('./studio-check');
const {embedded}=require('./studio-revisions');
const {assertPluginAvailable}=require('./plugin-uninstall');

function adapter(item) {
    const spec=item.engine==='python'?item._metadata?.workflow:item.workflow;
    if (!spec && item.studioKind==='rust') return 'text';
    if (spec?.version!==1 || !['text','json'].includes(spec.adapter)) return null;
    if (item.engine==='python') return /\.pyw?$/i.test(item.path)?spec.adapter:null;
    if (item.studioKind==='rust'||item.studioKind==='tools') return spec.adapter;
    return spec.adapter==='json' && item.main==='index.html'?'json':null;
}

async function validateResult(result,input) {
    if (result?.version!==1 || typeof result.text!=='string'||result.text.length>20000 ||
        !Array.isArray(result.files) || result.files.some(file=>!input.files.includes(file)) ||
        Object.keys(result).some(k=>!['version','text','files'].includes(k))) throw Error('工作流返回格式无效，或包含未授权文件。');
    return {text:result.text,files:result.files.length?await checkFiles(result.files):[]};
}

async function htmlCall(source,mode,value,signal) {
    const {BrowserWindow}=require('electron');
    const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,
        nodeIntegration:false,webSecurity:true,backgroundThrottling:false,partition:'sjz-flow-'+randomUUID()}});
    const wc=win.webContents;
    wc.session.setPermissionRequestHandler((_wc,_permission,respond)=>respond(false));
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('will-navigate',e=>e.preventDefault());
    const close=()=>{if (!win.isDestroyed()) win.destroy();};
    signal.addEventListener('abort',close,{once:true});
    const timer=setTimeout(close,15000);
    try {
        const policy='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">';
        await win.loadURL('data:text/html;charset=utf-8;base64,'+Buffer.from(policy+source).toString('base64'));
        const fn=mode==='text'?'sjzTransform':'sjzWorkflow';
        return await wc.executeJavaScript('window.'+fn+'('+JSON.stringify(value)+')');
    } catch {throw Error(signal.aborted?'已停止。':'效率工具处理超时或未返回有效结果，请检查工作流函数。');}
    finally {clearTimeout(timer);signal.removeEventListener('abort',close);close();}
}

// 每一步重新解析稳定 ID。只信任已安装清单声明的协议，不接受模板给出的命令或路径。
async function processStep({host,assets,id,text,files,signal,trial=false}) {
    const item=(await host.list(false)).find(p=>p.id===id);
    const mode=item&&adapter(item);
    if (!mode) throw Error('插件已移除或不再支持该协议。');
    const folder=item.engine==='python'?item.folderPath:item.path;
    const file=item.engine==='python'?item.path:path.join(folder,item.studioKind==='rust'?'main.rs':'index.html');
    assertPluginAvailable(file);
    if (!fs.lstatSync(folder).isDirectory()||!fs.lstatSync(file).isFile() || fs.statSync(file).size>1024*1024 ||
        path.dirname(file)!==folder) throw Error('不支持链接、嵌套或过大的程序入口。');
    if (typeof text!=='string'||text.length>20000) throw Error('工作流文字限 20000 字。');
    const input={version:1,text,files:files.length?await checkFiles(files):[]};
    const value=mode==='text'?text:input;
    const stdin=mode==='text'?text:JSON.stringify(value);
    let result;
    signal.throwIfAborted();
    if (item.engine==='python') {
        const runtime=await (host.python?.resolveRuntime?.(id)??host.environment.resolve());
        // 文本适配器不触发 Tk 主窗口。显式声明 JSON 的脚本自行处理 --sjz-workflow。
        const py="import sys,runpy,os\nsys.path.insert(0,os.path.dirname(sys.argv[1]))\nf=runpy.run_path(sys.argv[1])['sjz_transform']\ns=f(sys.stdin.buffer.read().decode('utf8'))\nassert isinstance(s,str)\nsys.stdout.buffer.write(s.encode('utf8'))";
        const args=mode==='text'?['-c',py,file]:[file,'--sjz-workflow'];
        const r=await command(runtime.executable,['-I','-B','-X','utf8',...args],{cwd:folder,env:runtime.env,signal},stdin);
        if (r.failed && trial) {
            // 仅反馈异常类型和行号，屏蔽本机路径、源码、异常参数与环境信息。
            const type=r.stderr.match(/^([a-zA-Z_]+(?:Error|Exception|Exit))\b/gm)?.at(-1)||'退出异常';
            const line=[...r.stderr.matchAll(/File "[^"]*?([a-zA-Z0-9_]+\.py)", line (\d+)/g)].at(-1);
            throw Error('Python '+type+(line?' · '+line[1]+' 第 '+line[2]+' 行':''));
        }
        if (r.failed) throw Error('Python 工作流执行失败，请检查解释器和接口。');
        result=r.stdout;
    } else if (item.studioKind==='rust') {
        const runner=require(path.join(assets,'rust','preload.js'));
        result=await runner.run(fs.readFileSync(file,'utf8'),stdin,signal,()=>{},folder,true);
    } else {
        const source=fs.readFileSync(file,'utf8');
        result=await htmlCall(item.studioKind==='tools'?embedded(source).source:source,mode,value,signal);
    }
    signal.throwIfAborted();
    if (mode==='text') result={...input,text:result};
    else if (typeof result==='string') {
        try {result=JSON.parse(result);} catch {throw Error('插件未返回有效 JSON。');}
    }
    return validateResult(result,input);
}
module.exports={adapter,processStep,validateResult};
