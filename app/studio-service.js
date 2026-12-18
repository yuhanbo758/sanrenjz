'use strict';
const fs = require('fs');
const path = require('path');
const flows = require('./studio-flows');
const actions=require('./studio-actions');
const {createStudioPlugins,readObject} = require('./studio-plugins');
const {checkFiles} = require('./file-actions');

function createStudioService({host,manager,assistant,assets,icons,backups,dialog,clipboard,storage,window,notify,exclusive}) {
    const plugins=createStudioPlugins({host,manager,assistant,assets,icons,backups});
    const projects=require('./studio-projects').createProjects({root:backups&&path.join(path.dirname(backups),'studio-projects'),plugins,storage});
    const triggers=flows.createTriggers(notify);
    const pick=async(title,properties,filters,defaultPath)=>{
        const r=await dialog.showOpenDialog(window(),{title,properties,filters,defaultPath});
        return r.canceled?null:r.filePaths[0];
    };
    const activity=require('./studio-activity').createActivity({backups,storage});
    const clips=require('./studio-clips').createClips(clipboard,pick);
    const confirm=async(message,detail,button)=>(await dialog.showMessageBox(window(),{
        type:'question',message,detail,buttons:['取消',button],defaultId:0,cancelId:0
    })).response===1;
    const environments=require('./studio-environment-service').createEnvironmentService({host,manager,confirm,pick,plugins,assistant});
    const preview=require('./studio-preview').createPreview();
    const live=require('./studio-preview').createPreview();
    const repair=require('./studio-repair').createRepair({plugins,assistant,host,assets,confirm,exclusive});
    let liveKey,activeAI=false;
    async function handle(op,r,progress) {
        if (op.startsWith('flow-clip-')) return clips.handle(op,r);
        if (op.startsWith('flow-history')) return activity.handle(op,r);
        if (op==='draft-recommend') return require('./studio-design').recommend(r,assistant,confirm);
        if (op==='draft-plan') return require('./studio-design').plan(r,assistant,confirm);
        if (op==='draft-repair') {
            const result=await repair.start(r,progress);
            if (result.draft&&preview.active(r.token)&&result.draft.kind==='tools') {
                try {await preview.open(result.draft,result.draft.token);}
                catch(e) {result.draft.previewError=e.message;}
            }
            return result;
        }
        if (op==='draft-repair-review') return repair.respond(r);
        if (op==='draft-repair-stop') {repair.stop();return {};}
        if (op==='draft-live-close') {
            if (r.key===liveKey) {liveKey=null;live.close();}
            return {};
        }
        if (op==='draft-live') {
            if (typeof r.key!=='string'||!r.key||r.key.length>64) throw Error('预览会话无效。');
            liveKey=r.key;
            let source,files,name,placeholder=false;
            if (r.design) {
                if (r.design.kind!=='tools') throw Error('实时预览仅适用于网页。');
                placeholder=r.behavior==='ai';
                const spec=await require('./studio-design').build({design:r.design,behavior:placeholder?'copy':r.behavior});
                ({source,files,name}=spec);
            } else {
                const base=r.token?plugins.draft(r.token):await plugins.preview(r.id);
                if (base?.kind!=='tools') throw Error('实时预览仅适用于网页。');
                await plugins.modify({...r,checkOnly:true});
                source=r.source;
                files=require('./studio-files').normalize('tools',r.files);
                name=base.name;
            }
            if (liveKey!==r.key) return {stale:true};
            return {...await live.open({source,files,name,kind:'tools'},r.key,true),placeholder};
        }
        if (op==='draft-catalog') return {items:require('./studio-design').catalog()};
        if (op==='draft-design') return plugins.design(r,confirm);
        if (op==='draft-center') {
            const result=projects.handle('draft-project-list',r);
            // 历史项目只用稳定条目 ID 关联当前程序，避免把同名草稿当成已安装版本。
            const installed=new Map((await plugins.list()).map(row=>[row.id,row]));
            for (const p of result.items) {
                const item=installed.get(p.target);
                p.installed=!!item;
                if (!p.round&&item) {p.kind=item.kind;p.name=item.name;}
                p.status=p.failed?'failed':p.round?'draft':item?'installed':p.target?'missing':'chat';
            }
            return result;
        }
        if (op.startsWith('draft-project-')) {
            const result=await projects.handle(op,r);
            if (op==='draft-project-open'||op==='draft-project-delete') {preview.close();liveKey=null;live.close();}
            return result;
        }
        if (op==='draft-preview-close') {preview.close(r.token);return {};}
        if (['draft-trial','draft-cases','draft-preview'].includes(op)) {
            const draft=plugins.draft(r.token);
            if (!draft) throw Error('此草稿已失效。');
            if (draft.id&&(await plugins.preview(draft.id)).digest!==draft.digest) throw Error('本地文件已变更，请重新生成。');
            if (draft.check?.blocked||draft.check?.error) throw Error('请先解决检查问题。');
            const {cases,runTrials,suggestCases,supportsTests}=require('./studio-trials');
            if (op==='draft-preview') {
                if (['tools','page'].includes(draft.kind)) return preview.open(draft,r.token);
                const python=draft.kind==='python';
                if (!python&&(draft.kind!=='rust'||typeof r.text!=='string'||r.text.length>20000)) throw Error('预览输入无效。');
                if (!await confirm('运行“'+draft.name+'”的临时副本？',
                    '程序拥有本机权限。请先核对入口和所有模块，只运行可信代码。不会安装插件或依赖。'+
                    (python?'预览最长 5 分钟，可关闭窗口或点击停止。':'将编译并传入你填写的标准输入。'),'信任并运行')) return {canceled:true};
                return exclusive(signal=>python?require('./studio-preview').pythonPreview(draft,host,signal):
                    runTrials({draft,host,assets,signal,tests:[{text:r.text}],progress,preview:true}));
            }
            if (!supportsTests(draft)) throw Error('此稿没有文本接口，请让 AI 添加文本工作流函数。');
            if (op==='draft-cases') {
                if (!await confirm('为“'+draft.name+'”生成测试用例？',
                    '向所选模型发送插件名称、简介及最近 8 轮开发要求（可能包含你提交的修复反馈）。不会附加源码或测试记录。只生成建议，请核对后再运行。'+
                    (r.replace?'生成成功后会替换当前用例。':''),'生成用例')) return {canceled:true};
                return suggestCases(draft,r,assistant);
            }
            const tests=cases(r.cases);
            if (!await confirm('运行“'+draft.name+'”的 '+tests.length+' 条测试？',
                '测试使用临时副本，不会安装草稿。Python 和 Rust 仍有本机访问权限。请先审查代码，取消后可以手动重测。测试结果仅在本机展示。','运行测试')) return {canceled:true};
            return exclusive(signal=>runTrials({draft,host,assets,signal,tests,progress}));
        }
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
            if (!await confirm('恢复“'+p.name+'”到所选版本？','当前入口与工作室管理的模块也会进入历史。保留配置和依赖。','恢复版本')) return {canceled:true};
            return plugins.restore(r.id,r.key,r.digest);
        }
        if (op==='draft-undo') {
            if (!await confirm('恢复上次修改前的源码？','恢复入口和工作室管理的模块，保留配置、依赖和其他资源。','恢复')) return {canceled:true};
            return plugins.restore(r.id);
        }
        if (op==='draft-export') return require('./studio-export').exportZip({plugins,host,dialog,window,confirm},r);
        if (op==='draft-create'||op==='draft-modify') {
            const manual=op==='draft-modify';
            if (!manual&&r.id) {
                const p=await plugins.preview(r.id);
                if (p.digest!==r.digest) throw Error('源码已变化，请重新预览。');
                if (!await confirm('将“'+p.name+'”的项目源码发给所选模型？','请先检查代码中不含密钥或隐私信息。发送所选草稿或入口及工作室辅助模块、最近的修改要求和已配置的依赖名称及版本。原生插件可能拥有系统权限。启用自动修复时最多再请求一次。','发送并修改')) return {canceled:true};
            }
            if (!manual&&!r.id&&plugins.draft(r.previousToken)?.manual&&
                !await confirm('发送手动编辑后的源码？','请核对源码和辅助文件不包含密钥或个人数据。','发送并修改')) return {canceled:true};
            const next=manual?await plugins.modify(r):await plugins.generate(r);
            if (preview.active(manual?r.token:r.previousToken)&&['tools','page'].includes(next.kind)&&!next.check?.blocked) {
                try {await preview.open(next,next.token);}
                catch(e) {next.previewError=e.message;}
            }
            return next;
        }
        if (op==='draft-clear') {liveKey=null;live.close();preview.close();plugins.clear();return {};}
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
        if (op==='draft-install') {
            const result=await plugins.install(r.token);
            preview.close(r.token);
            return result;
        }
        if (op==='flow-files') {
            const choice=await dialog.showOpenDialog(window(),{properties:['openFile','multiSelections']});
            return choice.canceled?{canceled:true}:{paths:await checkFiles(choice.filePaths)};
        }
        if (op==='flow-remove') {triggers.remove(r.id);return {};}
        if (op==='flow-take') return triggers.take(r.id);
        let rows=flows.catalog(await host.list(false));
        const quick=op==='flow-assist'||op==='flow-choices'||op==='flow-run'&&r.quick===true;
        const inputs=quick&&r.paths?.length?await checkFiles(r.paths):[];
        if (quick) rows=actions.choices(rows,inputs,host);
        if (op==='flow-choices') return {rows,plans:actions.suggestions(rows,inputs).map(f=>flows.normalize(f,rows))};
        if (op==='flow-assist') {
            const goal=r.goal?.trim();
            if (!goal||goal.length>1600||!r.route) throw Error('请填写需求并在 AI 与工作流中选择可用模型。');
            const counts=new Map();
            for (const file of inputs) {
                const ext=path.extname(file).toLowerCase();
                const type=/^\.[a-z0-9]{1,10}$/.test(ext)?ext:'其他';
                counts.set(type,(counts.get(type)||0)+1);
            }
            const context=inputs.length?'本批文件类型和数量 '+JSON.stringify([...counts])+'。所有步骤都要适用于整批文件。':'输入为文字或打开程序的请求。';
            const request={engine:r.engine,route:r.route,messages:[{role:'user',content:goal}],pictures:r.pictures,
                allowAnswer:!!r.pictures||(!inputs.length&&!r.hasText)};
            const flow=await flows.recommend(request,rows,assistant,context+'最多 8 步，打开窗口或交给插件只能放在最后一步。');
            if (flow.answer) return {answer:flow.answer};
            actions.checkSequence(flow,inputs);
            return {flow,rows};
        }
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
        if (quick) actions.checkSequence(flow,inputs);
        if (op==='flow-validate') return {flow};
        if (op==='flow-export') {
            const choice=await dialog.showSaveDialog(window(),{title:'分享模板（含指令和插件标识）',defaultPath:'workflow.json',filters:[{name:'工作流',extensions:['json']}]});
            if (choice.canceled) return {canceled:true};
            if (!/\.json$/i.test(choice.filePath)) throw Error('请保存为 .json 文件。');
            await fs.promises.writeFile(choice.filePath,JSON.stringify(flow,null,2),{flag:'wx'}).catch(()=>{throw Error('无法写入，请选择未被占用的新文件名。');});
            return {saved:true};
        }
        const descriptions=flow.steps.map(s=>actions.describe(s,rows));
        const labels=descriptions.join(' → ');
        const output=()=>pick('选择输出位置，将在其中创建新目录',['openDirectory','createDirectory']);
        const files=quick?inputs:r.paths?.length && !(op==='flow-schedule' && r.watch)?await checkFiles(r.paths):[];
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
                if (!hasFiles && /^(file:|send:|image$|copy$|workbook$)/.test(step.id)) throw Error('工作流需要输入文件。');
            }
            if (quick&&!files.length&&!r.text?.trim()&&flow.steps.some(s=>! /^(tools:|python:)/.test(s.id)))
                throw Error('请先粘贴需要处理的正文。');
            const prompt=flow.steps.filter(s=>s.id==='ai').map(s=>s.prompt).join('\n');
            // 操作助手已在页面内展示步骤并由用户执行，避免同一操作重复确认。
            if (!quick&&!await confirm('执行工作流？',labels+'\n文件数量 '+files.length+
                (ai?'\n文字和以下指令会发送到所选模型，可能计费。\n'+prompt:'')+
                '\n插件按顺序启动，不等待窗口关闭。处理步骤会读取当前文字或文件，Python 和 Rust 拥有本机权限。','确认执行')) return {canceled:true};
            const needsOutput=flow.steps.some(s=>['image','copy','save-text','workbook'].includes(s.id));
            const parent=needsOutput?await output():null;
            if (needsOutput && !parent) return {canceled:true};
            const model={handle(...args){
                activeAI=true;
                return assistant.handle(...args).finally(()=>{activeAI=false;});
            }};
            return activity.run({flow,labels:descriptions,paths:files,signal},checkpoint=>
                flows.execute({flow,rows,host,assets,manager:manager(),assistant:model,request:{...r,paths:files},parent,signal,progress,checkpoint}));
        });
    }
    return {handle,cancelCheck:plugins.stop,stop:()=>{if (activeAI) assistant.stop();},close:()=>{activity.close();clips.clear();repair.stop();liveKey=null;live.close();preview.close();triggers.close();environments.stop();plugins.stop();plugins.clear();}};
}
module.exports={createStudioService};
