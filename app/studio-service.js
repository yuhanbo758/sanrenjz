'use strict';
const fs = require('fs');
const path = require('path');
const flows = require('./studio-flows');
const {createStudioPlugins,readObject} = require('./studio-plugins');
const {checkFiles} = require('./file-actions');

function createStudioService({host,manager,assistant,assets,icons,backups,dialog,window,notify,exclusive}) {
    const plugins=createStudioPlugins({host,manager,assistant,assets,icons,backups});
    const triggers=flows.createTriggers(notify);
    const pick=async(title,properties,filters,defaultPath)=>{
        const r=await dialog.showOpenDialog(window(),{title,properties,filters,defaultPath});
        return r.canceled?null:r.filePaths[0];
    };
    const confirm=async(message,detail,button)=>(await dialog.showMessageBox(window(),{
        type:'question',message,detail,buttons:['取消',button],defaultId:0,cancelId:0
    })).response===1;
    const environments=require('./studio-environment-service').createEnvironmentService({host,manager,confirm,pick});
    let activeAI=false;
    async function handle(op,r,progress) {
        if (op.startsWith('draft-env-')) return environments.handle(op,r,progress);
        if (op==='draft-list') return {items:await plugins.list()};
        if (op==='draft-read') return plugins.preview(r.id);
        if (op==='draft-test') return {check:await plugins.test(r.id)};
        if (op==='draft-sample') {
            const p=await plugins.preview(r.id);
            if (p.digest!==r.digest) throw Error('代码已更改，请重新选择程序。');
            if (!await confirm('试运行已安装的“'+p.name+'”？','会执行程序代码。Python 和 Rust 拥有本机权限，请仅运行可信程序。本次不调用 AI。','试运行')) return {canceled:true};
            return exclusive(signal=>require('./workflow-protocol').processStep({host,assets,id:r.id,text:r.text,files:[],signal}));
        }
        if (op==='draft-history') return plugins.history(r.id,r.key);
        if (op==='draft-restore') {
            if (!r.key||!r.digest) throw Error('请先选择并对比版本。');
            const p=await plugins.preview(r.id);
            if (!await confirm('恢复“'+p.name+'”到所选版本？','当前入口也会进入版本历史。配置、依赖和其他文件保持不变。','恢复版本')) return {canceled:true};
            return plugins.restore(r.id,r.key,r.digest);
        }
        if (op==='draft-undo') {
            if (!await confirm('恢复上次修改前的源码？','仅替换该插件的入口文件，保留配置和辅助文件。','恢复')) return {canceled:true};
            return plugins.restore(r.id);
        }
        if (op==='draft-create') {
            if (r.id) {
                const p=await plugins.preview(r.id);
                if (p.digest!==r.digest) throw Error('源码已变化，请重新预览。');
                if (!await confirm('将“'+p.name+'”的入口源码发给所选模型？','请先检查代码中不含密钥或隐私信息。发送所选草稿或入口源码、最近的修改要求和已配置的依赖名称及版本。原生插件可能拥有系统权限。启用自动修复时最多再请求一次。','发送并修改')) return {canceled:true};
            }
            return plugins.generate(r);
        }
        if (op==='draft-clear') {plugins.clear();return {};}
        if (op==='draft-launch') {
            // 只有主窗口的明确运行手势走此入口。自启动、浏览和导入仍只允许展示界面。
            const item=(await host.list(false)).find(p=>p.id===r.id && p.studioKind==='rust');
            if (!item) throw Error('Rust 程序已移除。');
            const result=await host.run(item.id);
            if (!result.success) throw Error(result.error||'未能打开程序。');
            const win=manager().pluginWindows.get(item.name);
            if (!win) throw Error('未能定位 Rust 程序窗口。');
            await require('./plugin_runtime/plugin-window-ready').waitForPluginWindowReady(win.webContents);
            const url=require('url').pathToFileURL(path.join(item.path,'index.html')).href;
            if (win.webContents.getURL()!==url || !await win.webContents.executeJavaScript(
                "(()=>{const b=document.getElementById('start');if(!b?.onclick||b.disabled)return false;b.click();return true;})()"))
                throw Error('启动入口不可用或程序正在运行。');
            return {success:true};
        }
        if (op==='draft-rust') {
            const file=await pick('选择可信的 Rust 单文件程序',['openFile'],[{name:'Rust',extensions:['rs']}]);
            return file?plugins.rust(file):{canceled:true};
        }
        if (op==='draft-install') return plugins.install(r.token);
        if (op==='flow-files') {
            const choice=await dialog.showOpenDialog(window(),{properties:['openFile','multiSelections']});
            return choice.canceled?{canceled:true}:{paths:await checkFiles(choice.filePaths)};
        }
        if (op==='flow-remove') {triggers.remove(r.id);return {};}
        if (op==='flow-take') return triggers.take(r.id);
        const rows=flows.catalog(await host.list(false));
        if (op==='flow-list') return {rows,gallery:flows.gallery,jobs:triggers.list()};
        if (op==='flow-plan') return {flow:await flows.recommend(r,rows,assistant)};
        if (op==='flow-import') {
            const file=await pick('导入工作流模板',['openFile'],[{name:'工作流',extensions:['json']}]);
            if (!file) return {canceled:true};
            const stat=fs.lstatSync(file);
            if (!stat.isFile() || stat.size>128000) throw Error('模板文件过大或无效。');
            return {flow:flows.normalize(readObject(fs.readFileSync(file,'utf8')),rows)};
        }
        const flow=flows.normalize(r.flow,rows);
        if (op==='flow-validate') return {flow};
        if (op==='flow-export') {
            const choice=await dialog.showSaveDialog(window(),{title:'分享模板（含指令和插件标识）',defaultPath:'workflow.json',filters:[{name:'工作流',extensions:['json']}]});
            if (choice.canceled) return {canceled:true};
            if (!/\.json$/i.test(choice.filePath)) throw Error('请保存为 .json 文件。');
            await fs.promises.writeFile(choice.filePath,JSON.stringify(flow,null,2),{flag:'wx'}).catch(()=>{throw Error('无法写入，请选择未被占用的新文件名。');});
            return {saved:true};
        }
        const labels=flow.steps.map(s=>rows.find(a=>a.id===s.id).label).join(' → ');
        const output=()=>pick('选择输出位置，将在其中创建新目录',['openDirectory','createDirectory']);
        const files=r.paths?.length && !(op==='flow-schedule' && r.watch)?await checkFiles(r.paths):[];
        if (op==='flow-schedule') {
            let folder,parent;
            if (r.watch) {
                folder=await pick('监听此目录的新增文件（不含子目录）',['openDirectory']);
                if (!folder) return {canceled:true};
                if (!fs.lstatSync(folder).isDirectory() || /^[\\/]{2}/.test(folder)) throw Error('请选择本地目录。');
                folder=fs.realpathSync(folder);
            }
            if (r.auto) {
                if (!flow.steps.every(s=>['copy','image'].includes(s.id))) throw Error('自动执行仅支持副本和图片步骤。');
                if (!folder && !files.length) throw Error('定时自动处理需要先选择文件。');
                parent=await output();
                if (!parent) return {canceled:true};
            }
            const detail=labels+'\n'+(folder||'每天 '+r.time+' · '+files.length+' 个文件')+
                (parent?'\n自动写入新目录 · '+parent:'\n仅加入待办，需手动确认。')+'\n退出应用后失效，不保存输入文字。';
            if (!await confirm('启用触发器？',detail,'启用')) return {canceled:true};
            return triggers.add({flow,folder,time:r.time,paths:files,automatic:parent?async paths=>{
                if (folder && (!fs.lstatSync(folder).isDirectory() || fs.realpathSync(folder)!==folder)) throw Error('监听目录已改变。');
                const result=await exclusive(signal=>flows.execute({flow,rows,manager:manager(),request:{paths},parent,signal,progress:()=>{}}));
                return '完成 · '+path.dirname(result.files[0]);
            }:null});
        }
        if (op!=='flow-run') throw Error('未知工作流操作。');
        return exclusive(async signal=>{
            const ai=flow.steps.some(s=>s.id==='ai');
            if (ai && !r.route) throw Error('请先选择可用模型。');
            let hasFiles=files.length>0;
            for (const step of flow.steps) {
                if (step.id==='save-text') hasFiles=true;
                if (!hasFiles && /^(file:|send:|image$|copy$)/.test(step.id)) throw Error('工作流需要输入文件。');
            }
            const prompt=flow.steps.filter(s=>s.id==='ai').map(s=>s.prompt).join('\n');
            if (!await confirm('执行工作流？',labels+'\n文件数量 '+files.length+
                (ai?'\n文字和以下指令会发送到所选模型，可能计费。\n'+prompt:'')+
                '\n插件按顺序启动，不等待窗口关闭。处理步骤会读取当前文字或文件，Python 和 Rust 拥有本机权限。','确认执行')) return {canceled:true};
            const needsOutput=flow.steps.some(s=>['image','copy','save-text'].includes(s.id));
            const parent=needsOutput?await output():null;
            if (needsOutput && !parent) return {canceled:true};
            const model={handle(...args){
                activeAI=true;
                return assistant.handle(...args).finally(()=>{activeAI=false;});
            }};
            return flows.execute({flow,rows,host,assets,manager:manager(),assistant:model,request:{...r,paths:files},parent,signal,progress});
        });
    }
    return {handle,cancelCheck:plugins.stop,stop:()=>{if (activeAI) assistant.stop();},close:()=>{triggers.close();environments.stop();plugins.stop();plugins.clear();}};
}
module.exports={createStudioService};
