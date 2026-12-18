(() => {
    const root = document.getElementById('studio');
    root.innerHTML = require('fs').readFileSync(require('path').join(avatarDocumentDirectory,'assets','studio.html'),'utf8');
    const el = name => document.getElementById('studio-'+name);
    const icons=[
        'M20 15a3 3 0 0 1-3 3H9l-5 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3ZM8 9h8M8 13h5',
        'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M16 8h.1',
        'M3 3h6v6H3zM15 15h6v6h-6zM9 6h6a3 3 0 0 1 3 3v6M6 9v6a3 3 0 0 0 3 3h6',
        'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
        'M3 4h18v16H3zM3 9h18M9 9v11',
        'M8 6l-6 6 6 6M16 6l6 6-6 6M14 3l-4 18',
        'M4 4h16v16H4zM8 2v2m8-2v2M8 20v2m8-2v2M2 8h2m-2 8h2m16-8h2m-2 8h2M9 9h6v6H9z',
        'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z',
        'M4 16L17 3l4 4L8 20H4zM14 6l4 4M13 20h8'
    ];
    const hints=['整理文本与数据','制作桌面小程序','编写高效处理工具','按需求编排操作','续写、检查与回退','批量转换与命名'];
    root.querySelectorAll('.studio-nav [aria-pressed]:not(#studio-hub-tab),[data-example]').forEach((button,i)=>{
        button.insertAdjacentHTML('afterbegin','<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+(icons[i]||icons[1])+'"/></svg>');
        if (i>=4) button.append(Object.assign(document.createElement('small'),{textContent:hints[i-4]}));
    });
    const ipc = require('electron').ipcRenderer;
    const engine = el('engine'), model = el('model'), status = el('status'), history = el('history'), input = el('input');
    const defaults = {width:1200,format:'webp',quality:85,number:true,prefix:''};
    const key = 'sanrenjz.studio.v1';
    let prefs = {}, valid = true;
    try {
        prefs = JSON.parse(localStorage.getItem(key) || '{}');
        if (!prefs || typeof prefs!=='object' || Array.isArray(prefs) || (prefs.templates && !Array.isArray(prefs.templates))) throw Error();
    } catch { prefs = {}; valid = false; status.textContent='本地偏好损坏，已保留原记录。'; }
    prefs.templates ||= [];
    const save = () => {
        try {
            if (!valid) throw Error();
            localStorage.setItem(key,JSON.stringify(prefs));
        } catch { status.textContent='无法保存偏好，原记录已保留。'; }
    };
    if (prefs.engine==='opencode') engine.value='opencode';
    let existing=null, selection=0, draft=null;
    const management=window.createStudioManagement({call,ipc,el,refresh:async id=>{await targets(id);await sessions.persist();}});
    function continueDraft(d) {
        if (!d&&draft) call('draft-preview-close').catch(()=>{});
        draft=d;
        el('cases-tip').textContent='';
        el('save-cases').hidden=true;
        el('suggest').disabled=busy||!d||d.kind==='page'||d.check?.blocked||!ready||!model.value;
        resetReport();
        el('trial').disabled=busy||!d||d.kind==='page'||!!d.check?.blocked;
        el('round').hidden=!d;
        el('round').querySelector('strong').textContent=d?d.name+' · 第 '+d.round+' 稿 · 下一条将在此稿上修改':'';
        if (d) {el('multi').checked=!!d.files?.length;input.focus();}
    }
    el('detach').onclick=()=>{continueDraft(null);sessions.persist();};
    el('versions').onclick=()=>management.versions(existing);
    let messages = [], paths = [], ready = false, initialized = false, busy = false, running = false, revision = 0;
    async function call(op, data={}) {
        const result = await ipc.invoke('studio:request',op,{engine:engine.value,...data});
        if (result.error && !result.folder) throw new Error(result.error);
        return result;
    }
    const images=window.studioImages;
    let attached=[];
    function attach(files) {
        attached=files;
        const strip=el('pictures');
        images.strip(strip,files,attach);
        if (files.length) {
            const local=document.createElement('button');
            local.textContent='在操作助手处理';
            local.onclick=()=>window.actionDesk.open({paths:files,goal:input.value.trim()});
            strip.append(local,Object.assign(document.createElement('small'),{textContent:'发送时附上完整图片，仅限本轮'}));
        }
    }
    const reading=images.bind({target:input,call,get:()=>attached,set:attach,status:msg=>status.textContent=msg,locked:()=>busy});
    const original=new WeakMap();
    function getState() {
        // 历史以纯文本保存，避免重新执行旧消息中的 HTML 或按钮事件。
        const turns=[...history.children].slice(-120).map(item=>({
            role:item.classList.contains('user')?'user':'assistant',
            content:(original.get(item)??item.firstChild?.textContent??'').slice(0,20000),
            latest:!!draft&&item.dataset.token===draft.token
        }));
        return {token:draft?.token,state:{turns,messages:messages.slice(-14),mode:mode.value,
            target:mode.value==='edit'?existing?.id:null,external:el('external').checked,multi:el('multi').checked,
            cases:el('cases').value,autoCases:el('auto-cases').checked,autoTest:el('auto-test').checked,report:el('trial-result').textContent,feedback:el('fix').dataset.message||''}};
    }
    async function restore(p) {
        const s=p?.state;
        attach([]);
        history.replaceChildren();messages=s?.messages||[];input.value='';
        el('welcome').hidden=false;
        mode.value=s?.mode||'chat';
        el('multi').checked=!!s?.multi;
        el('external').checked=!!s?.external;
        el('auto-test').checked=!!s?.autoTest;
        el('auto-cases').checked=!!s?.autoCases;
        el('cases').value=s?.cases||'';
        el('cases').rows=Math.max(2,Math.min(5,el('cases').value.split('\n').length));
        await mode.onchange(null,s?.target);
        for (const t of s?.turns||[]) {
            if (t.latest&&p.draft) editor.preview(p.draft);
            else bubble(t.role,t.content);
        }
        if (p?.draft) {
            continueDraft(p.draft);
            el('trial-result').textContent=s.report||'';
            el('fix').dataset.message=s.feedback||'';
            el('fix').hidden=el('repair-bar').hidden=!s.feedback;
            el('cases-panel').open=!!s.report||!!s.cases||!!s.autoCases||!!s.autoTest;
        }
        history.scrollTop=history.scrollHeight;
    }
    const sessions=window.createStudioSessions({el,call,engine,model,prefs,save,getState,restore,task,status});
    async function installDraft(token) {
        if (busy) throw Error('请等待当前操作完成。');
        busy=true;buttons();
        try {return await call('draft-install',{token});}
        finally {busy=false;buttons();}
    }
    function previewDraft(d) {
        const token=d.token;
        if (d.kind!=='rust') return task(d.kind==='python'?'python':'preview',async()=>{
            const r=await call('draft-preview',{token});
            status.textContent=r.canceled?'已取消预览。':r.finished?'Python 窗口已关闭。':
                d.kind==='page'?'仅预览内联内容，外部资源与宿主功能已停用。':'预览已打开。继续修改此稿可自动刷新。';
        });
        const dialog=el('rust-preview'),stdin=el('rust-stdin'),stdout=el('rust-stdout');
        const start=el('rust-start'),stop=el('rust-stop'),close=el('rust-close');
        el('rust-caption').textContent=d.name+' · 第 '+d.round+' 稿';
        stdin.value='';
        stdout.textContent='等待运行';
        dialog.oncancel=e=>{if (busy) e.preventDefault();};
        dialog.onclose=()=>{stdin.value=stdout.textContent='';};
        close.onclick=()=>dialog.close();
        stop.onclick=()=>call('stop-workflow');
        start.onclick=()=>task('preview',async()=>{
            start.disabled=close.disabled=stdin.disabled=true;stop.hidden=false;
            stdout.textContent='等待确认…';
            try {
                const r=await call('draft-preview',{token,text:stdin.value});
                stdout.textContent=r.canceled?'已取消。':r.output||'运行完成，无输出。';
            } catch(e) {stdout.textContent=e.message;}
            finally {start.disabled=close.disabled=stdin.disabled=false;stop.hidden=true;status.textContent='';}
        });
        dialog.showModal();
        stdin.focus();
    }
    function resetReport() {
        el('trial-result').textContent=el('fix').dataset.message='';
        el('fix').hidden=el('repair-bar').hidden=true;
    }
    el('cases').oninput=()=>{
        resetReport();
        el('cases-tip').textContent='';
        el('save-cases').hidden=!draft;
    };
    el('save-cases').onclick=()=>task('project',async()=>{
        status.textContent='';
        await sessions.persist();
        if (!status.textContent) {el('save-cases').hidden=true;el('cases-tip').textContent='用例已保存。';}
    });
    async function suggest() {
        const box=el('cases');
        const result=await call('draft-cases',{token:draft.token,route:model.value,replace:!!box.value.trim()});
        if (result.canceled) {status.textContent='已取消，原用例已保留。';return;}
        resetReport();
        box.value=result.text;
        box.rows=Math.max(2,result.count);
        el('cases-tip').textContent='AI 建议了 '+result.count+' 条用例，请核对输入和预期输出，再测试当前草稿。';
        el('save-cases').hidden=true;
        status.textContent='';
        box.focus();
        return true;
    }
    el('suggest').onclick=()=>task('suggest',async()=>{if (await suggest()) await sessions.persist();});
    function showReport(result) {
        const log=el('trial-result');
        resetReport();
        const failed=[];
        log.textContent=result.results.map((r,i)=>{
            if (!r.ok) failed.push('第 '+(i+1)+' 条 · '+r.error);
            return (r.ok?'✓':'×')+' '+(i+1)+'  '+(r.error||'通过')+(r.actual===undefined?'':' · 输出 '+JSON.stringify(r.actual))+
                (r.expected===undefined?'':' · 预期 '+JSON.stringify(r.expected));
        }).join('\n');
        if (failed.length) {
            el('fix').dataset.message='请根据以下失败反馈修复当前草稿，保留其他功能。\n'+failed.join('\n')+'\n测试用例\n'+(el('cases').value||'abc中文');
            el('fix').hidden=false;
        }
        el('repair-bar').hidden=!failed.length;
    }
    async function trial() {
        if (!draft) return;
        const panel=el('cases-panel'),log=el('trial-result');
        panel.open=true;
        el('cases-tip').textContent='';el('save-cases').hidden=true;
        resetReport();
        log.textContent='等待确认运行…';
        el('stop').dataset.task='trial';
        try {
            const result=await call('draft-trial',{token:draft.token,cases:el('cases').value});
            if (result.canceled) {log.textContent='已取消，未运行。';return;}
            showReport(result);
        } catch(e) {log.textContent=e.message;}
    }
    el('auto-cases').onchange=el('auto-test').onchange=()=>{el('cases-panel').open=el('auto-test').checked||el('auto-cases').checked;};
    el('trial').onclick=()=>task('trial',async()=>{await trial();status.textContent='';await sessions.persist();});
    const review=el('review');
    ipc.on('studio:progress',(_,op,value)=>{
        if (op!=='draft-repair'||el('stop').dataset.task!=='repair'||!busy) return;
        if (typeof value==='string') {status.textContent=value;return;}
        review.querySelector('strong').textContent=(value.round?'第 '+value.round+' 次修复':'原稿')+' · 审阅 '+value.kind+' 代码';
        review.querySelector('pre').textContent=value.source+(value.files||[]).map(f=>'\n\n── sjz_parts/'+f.name+' ──\n'+f.source).join('');
        review.returnValue='';
        review.onclose=()=>{
            review.querySelector('pre').textContent='';
            call('draft-repair-review',{id:value.id,ok:review.returnValue==='run'}).catch(()=>{});
        };
        review.showModal();
        review.querySelector('pre').scrollTop=0;
    });
    el('repair').onclick=()=>task('repair',async()=>{
        const token=draft.token;
        try {
            const r=await call('draft-repair',{token,route:model.value,cases:el('cases').value,limit:Number(el('repair-limit').value)});
            if (r.canceled) {status.textContent='已停止，保留原稿。';return;}
            if (draft?.token!==token) throw Error('项目已切换，未载入修复稿。');
            if (r.draft) {
                editor.preview(r.draft);continueDraft(r.draft);
                history.scrollTop=history.scrollHeight;
            }
            showReport(r.report);
            const summary=r.draft?'修复通过，已生成新稿。':r.report.ok?'原稿复测通过，未调用模型。':'未全部通过，已保留原稿和原稿复测结果。';
            el('trial-result').scrollTop=0;
            el('trial-result').textContent=r.log.join('\n')+'\n'+summary+'\n'+el('trial-result').textContent;
            status.textContent=summary;
            await sessions.persist();
        } finally {if (review.open) review.close('cancel');}
    });
    el('fix').onclick=()=>{
        input.value=el('fix').dataset.message;
        el('auto-test').checked=true;
        input.focus();
        status.textContent='请核对用例后发送。修复稿会再次请求运行测试。';
    };
    ipc.on('studio:progress',(_,op,text)=>{if (op==='draft-trial') el('trial-result').textContent=text;});
    ipc.on('studio:progress',(_,op,text)=>{if (op==='draft-preview') el('rust-stdout').textContent=text;});
    function page(flow) {
        const selected=typeof flow==='string'?flow:flow?'flow':'chat';
        for (const id of ['chat','flow','editor','market','hub']) {
            el(id).hidden=id!==selected;
            el(id+'-tab').setAttribute('aria-pressed',String(id===selected));
        }
        if (selected!=='hub') hub.stopPreview();
        if (['editor','market'].includes(selected)) editor.refresh();
    }
    function clear(routeChanged=false) {
        sessions.reset(routeChanged);
        call('draft-clear').catch(()=>{});
        restore(null).catch(e=>status.textContent=e.message);
    }
    function buttons() {
        for (const id of ['engine','model','clear','mode','input','find','target','test','undo','retry','sample-run']) el(id).disabled = busy;
        el('pictures').inert=busy;
        sessions.lock(busy);
        el('hub-tab').disabled=busy;
        el('hub').querySelectorAll('header,section').forEach(n=>n.inert=busy);
        el('multi').disabled=busy||!!draft?.files?.length||!!existing?.files?.length||(mode.value==='edit'&&!existing?.multi);
        el('trial').disabled=busy||!draft||draft.kind==='page'||!!draft.check?.blocked;
        el('suggest').disabled=el('trial').disabled||!ready||!model.value;
        el('repair').disabled=el('suggest').disabled;
        el('repair-limit').disabled=busy;
        el('save-cases').disabled=busy;
        el('auto-cases').disabled=el('auto-test').disabled=busy||existing?.kind==='page';
        el('cases').disabled=el('fix').disabled=busy;
        el('send').disabled = busy || !ready || !model.value || (el('mode').value==='edit'&&!existing);
        el('external-label').hidden=!['rust','python'].includes(mode.value==='edit'?existing?.kind:mode.value);
        el('external').disabled=busy;
        el('edit-code').disabled=el('export-zip').disabled=busy||!existing||existing.kind==='page';
        el('test').disabled=busy||!existing;
        el('undo').disabled=busy||!existing?.undo;
        el('versions').disabled=busy||!existing;
        el('detach').disabled=busy;
        el('project-name').textContent=existing?existing.name:'选择要开发的插件';
        el('project').querySelector('p').textContent=existing?'当前入口 · '+existing.digest.slice(0,10)+'  /  修改前自动保存版本':'选择下方插件，核对源码后再描述要做的修改。';
        history.querySelectorAll('button[data-draft]').forEach(b=>b.disabled=busy);
        model.title=model.selectedOptions[0]?.textContent||'';
        window.aiSettings?.sync();
    }
    async function task(op, action) {
        if (busy) return;
        busy = true; buttons();el('stop').dataset.task=op;
        el('stop').hidden = !['chat','install','check','sample','trial','suggest','python','repair'].includes(op);
        status.textContent = ({repair:'准备复测原稿…',export:'正在准备 ZIP…',python:'请确认运行，关闭 Python 窗口或点击停止即可结束。',preview:'打开预览…',suggest:'正在生成用例…',project:'正在读取项目…',trial:'正在测试草稿…',status:'正在检测本机 CLI…',models:'正在读取已连接模型…',chat:'正在等待回复…',check:'正在检查…',sample:'正在试运行…',restore:'等待确认恢复…',install:'等待确认并下载安装…'})[op];
        try { await action(); }
        catch (error) { status.textContent=error.message; }
        finally { busy=false; el('stop').hidden=true; buttons(); }
    }
    // 侧栏只负责路由切换，CLI 检测信息由设置页按引擎读取。
    const cliState={};
    function refresh(op='status',resume=false) {
        return task(op,async()=>{
            let result = await call(op);
            if (result.canceled) { status.textContent='已取消。'; return; }
            const codex = engine.value==='codex';
            if (op!=='models') {
                ready = !!result.version;
                const {version,source,login,available,installVersion}=result;
                cliState[engine.value]={version,source,login,available,installVersion};
            }
            // 单独读取的 OpenCode 连接不会自动写入共享目录。重启后仅恢复用户明确选过的本机路由。
            let missingConnection=false;
            if (!codex&&op==='status'&&ready&&prefs.connectedRoute&&prefs.connectedRoute===prefs.opencode&&
                !result.models.some(m=>m.id===prefs.opencode)) {
                try {result=await call('models');} catch {missingConnection=true;}
            }
            const before = model.value;
            model.replaceChildren();
            if (codex) model.add(new Option('Codex 登录 · 默认模型','default'));
            for (const m of result.models) {
                const option=new Option(m.label,m.id);
                if (m.connected) option.dataset.connected='1';
                model.add(option);
            }
            const choice = prefs[engine.value] || result.models.find(m=>m.selected)?.id;
            if (choice) model.value=choice;
            if (before && before!==model.value) changeRoute();
            status.textContent = !ready ? (result.available ? '未找到 CLI，请前往「设置 → AI」安装。' : '请手动安装 CLI，然后在「设置 → AI」重新检测。') :
                !model.value ? (choice?'原模型不可用，请重新选择。':'请在「设置 → AI」添加模型或读取 OpenCode 连接。') : '';
            if (!model.value) model.add(new Option('请选择模型',''),0);
            if (!model.value) model.selectedIndex=0;
            if (missingConnection) status.textContent='无法读取已选的 OpenCode 连接，请检查登录后重新检测。';
            await sessions.list(resume);
            hub.syncModel();
        });
    }
    function changeRoute() {
        // 对话历史按模型隔离，保留尚未发出的文字和图片。
        const typed=input.value,files=attached;
        clear(true);
        input.value=typed;attach(files);
    }
    engine.onchange = () => { changeRoute(); model.replaceChildren(); hub.syncModel(); ready=false; prefs.engine=engine.value; save(); refresh(); };
    model.onchange = () => {
        changeRoute();
        prefs[engine.value]=model.value;
        if (engine.value==='opencode') prefs.connectedRoute=model.selectedOptions[0]?.dataset.connected?model.value:'';
        status.textContent='';save();buttons();hub.syncModel();
        sessions.list().catch(e=>status.textContent=e.message);
    };
    el('clear').onclick=()=>{clear();input.value='';status.textContent='';};
    el('stop').onclick=()=>call(el('stop').dataset.task==='repair'?'draft-repair-stop':['sample','trial','python'].includes(el('stop').dataset.task)?'stop-workflow':'cancel');
    el('chat-tab').onclick=()=>page(false);
    el('flow-tab').onclick=()=>page(true);
    const editor=window.createStudioEditor({el,call,ipc,page,bubble,suggestion,model,status});
    for (const id of ['market','editor']) el(id+'-tab').onclick=()=>page(id);
    const mode=el('mode');
    function switchable() {
        return (!input.value.trim()&&el('save-cases').hidden)||confirm('当前有未发送的文字或未保存的用例，仍要切换项目吗？');
    }
    const hub=window.createStudioHub({el,call,model,page,task,status,prefs,save,
        open:async id=>{
            if (!switchable()) return;
            await sessions.load(id);
            page(false);
            status.textContent='';
        },
        startProgram:async(kind,goal)=>{
            if (!switchable()) return;
            sessions.reset();
            await restore(null);
            mode.value=kind;await mode.onchange();
            page(false);input.value=goal;
            status.textContent='请核对需求后点击生成，原项目仍保留在项目中心。';
        },
        create:async (options,samples)=>{
            if (!switchable()) return;
            const d=await call('draft-design',{...options,route:model.value});
            if (d.canceled) {status.textContent='已取消生成。';return;}
            // 生成成功后才切换项目，失败、取消均不丢失原有对话。
            sessions.reset();
            await restore(null);
            mode.value=d.kind;
            await mode.onchange();
            bubble('user',d.name);
            editor.preview(d);continueDraft(d);
            el('cases').value=d.cases||samples||'';
            el('cases-panel').open=!!el('cases').value;
            if (samples) el('cases-tip').textContent='AI 根据默认选项给出了样例，请核对预期输出后再测试。';
            page(false);
            history.scrollTop=history.scrollHeight;
            status.textContent=d.check.label;
            await sessions.persist();
        }
    });
    el('hub-tab').onclick=()=>hub.show('projects');
    async function accept(r) {
        busy=true;
        try {
            editor.preview(r);
            continueDraft(r);
            history.scrollTop=history.scrollHeight;
            buttons();
            status.textContent=r.check.label;
            await sessions.persist();
        } finally {busy=false;buttons();}
    }
    const source=window.createStudioSource({call,model,accept});
    function editSource(p) {
        if (p.token&&draft?.token!==p.token) throw Error('请从最新草稿进入编辑。');
        source(p);
    }
    function analyze(p) {
        if (p.token!==draft?.token) throw Error('请在最新草稿中管理依赖。');
        management.dependencies(p,async()=>{
            const r=await call('draft-modify',{token:p.token,route:model.value,source:p.source,files:p.files});
            await accept(r);
        });
    }
    function exportZip({token,id,digest}) {
        return task('export',async()=>{
            const result=await call('draft-export',{token,id,digest});
            status.textContent=result.canceled?'已取消导出。':'已导出 '+result.count+' 个文件 · '+result.path;
        });
    }
    el('edit-code').onclick=()=>editSource(existing);
    el('export-zip').onclick=()=>exportZip(existing);
    async function selectTarget() {
        continueDraft(null);
        const ticket=++selection;
        existing=null;buttons();
        input.placeholder='描述要修改的功能，或先点本地检查';
        el('existing-source').textContent=el('diagnostic').textContent='';
        el('sample').hidden=true;el('sample-result').textContent='';
        el('sample-in').value=el('sample-out').value='';
        const id=el('target').value;
        if (!id) {el('diagnostic').textContent='可修改效率工具 HTML、Rust 和 Python 明文入口。';return;}
        try {
            const data=await call('draft-read',{id});
            if (ticket!==selection) return;
            existing={...data,sample:el('target').selectedOptions[0].dataset.sample==='true',undo:el('target').selectedOptions[0].dataset.undo==='true'};
            el('existing-source').textContent=data.source+(data.files||[]).map(f=>'\n\nsjz_parts/'+f.name+'\n'+f.source).join('');
            el('multi').checked=!!data.files?.length;
            if (data.kind==='page') el('auto-cases').checked=el('auto-test').checked=false;
            el('sample').hidden=!existing.sample;
            el('diagnostic').textContent='本地检查不调用模型。发送时会附上入口和工作室管理的模块。';
        } catch(e) {if (ticket===selection) el('diagnostic').textContent=e.message;}
        buttons();
    }
    async function targets(id) {
        const ticket=++selection;
        existing=null;buttons();
        try {
            const {items}=await call('draft-list');
            if (ticket!==selection) return;
            el('target').replaceChildren(new Option('选择要修改的插件',''));
            for (const p of items) {
                const option=new Option(({page:'原生页面',tools:'效率工具',python:'Python',rust:'Rust'})[p.kind]+' · '+p.name,p.id);
                option.title=p.id;option.dataset.undo=String(p.undo);option.dataset.sample=String(p.sample);
                el('target').add(option);
            }
            el('target').value=id||'';
            await selectTarget();
        } catch(e) {status.textContent=e.message;}
    }
    el('target').onchange=selectTarget;
    el('test').onclick=()=>task('check',async()=>{
        status.textContent='正在检查入口…';
        const {check}=await call('draft-test',{id:existing.id});
        status.textContent=el('diagnostic').textContent=check.error||check.label;
        if (check.error) input.value='请修复这个问题并保留原有功能。'+check.error;
    });
    el('sample-run').onclick=()=>task('sample',async()=>{
        const text=el('sample-in').value,expected=el('sample-out').value;
        const result=await call('draft-sample',{id:existing.id,digest:existing.digest,text});
        if (result.canceled) {status.textContent='已取消。';return;}
        const failed=expected && expected!==result.text;
        status.textContent=failed?'输出不一致，请核对修复要求。':expected?'样例通过':'试运行结束';
        el('sample-result').textContent=status.textContent+'\n'+result.text;
        if (failed) input.value='请修复输入 '+JSON.stringify(text)+' 时的结果，应输出 '+JSON.stringify(expected)+'。保留其他功能。';
    });
    el('undo').onclick=()=>task('restore',async()=>{
        const id=existing.id;
        const r=await call('draft-undo',{id});
        if (r.updated) {await targets(id);status.textContent='已恢复上一个版本。';await sessions.persist();}
        else status.textContent='已取消。';
    });
    mode.onchange=async(event,id)=>{
        continueDraft(null);
        el('cases-panel').open=(el('auto-test').checked||el('auto-cases').checked)&&['tools','python','rust','edit'].includes(mode.value);
        el('project').hidden=el('existing').hidden=mode.value!=='edit';
        el('find').hidden=mode.value!=='chat';
        el('retry-label').hidden=!['tools','python','rust','edit'].includes(mode.value);
        const loading=mode.value==='edit'?targets(id):null;
        if (!loading) {selection++;existing=null;el('existing-source').textContent='';buttons();}
        el('mode-help').textContent=({chat:'',tools:'离线 HTML 工具 · 先预览再安装',python:'标准库 Tkinter 窗口 · 先预览再安装',
            rust:'标准库 Rust · 本机编译检查',edit:'可连续修改草稿，确认后再应用',plan:'向所选模型发送可见插件和操作名称',image:'生成可修改的图片步骤'})[mode.value];
        el('send').textContent=mode.value==='chat'?'发送':mode.value==='edit'?'生成修改稿':'生成';
        input.placeholder=({chat:'输入问题，也可以直接粘贴截图…',tools:'例如：制作一个文本行去重和统计工具',python:'例如：生成一个带清空按钮的单位换算器',
            rust:'例如：统计输入文字的行数和单词数',edit:'描述要修改的功能，或先点本地检查',plan:'例如：把图片缩放到 1200 像素，转成 WebP 再校验',image:'描述宽度、格式和编号规则'})[mode.value];
        await loading;
    };
    let lastExample='';
    input.addEventListener('input',()=>{lastExample='';});
    function example(button) {
        if (busy) return;
        page(false);
        mode.value=button.dataset.mode||(button.hasAttribute('data-plan')?'image':'chat');mode.onchange();
        // 切换任务只替换未编辑的示例，保留用户已经写好的需求。
        if (!input.value.trim()||input.value===lastExample) {
            lastExample=button.dataset.example;
            input.value=lastExample;
        }
        input.focus();
    }
    root.querySelectorAll('[data-example]').forEach(b=>b.onclick=()=>example(b));
    el('generate').onclick=()=>example(root.querySelector('[data-plan]'));
    function bubble(role, content) {
        const item = document.createElement('article');
        item.className = role;
        if (role==='assistant') {
            const rendered=document.createElement('div');
            rendered.className='ai-markdown';
            rendered.innerHTML=renderPluginMarkdown(content);
            item.append(rendered);
            original.set(item,content);
        } else item.textContent=content;
        history.append(item);
        el('welcome').hidden=true;
        history.scrollTop=history.scrollHeight;
        return item;
    }
    function suggestion(item, label, callback) {
        const b=document.createElement('button'); b.textContent=label; b.onclick=callback; item.append(b);
        history.scrollTop=history.scrollHeight;
    }
    function readPlan(text) {
        const p = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,''));
        if (!p || !p.width || !p.format || Object.keys(p).some(k=>!Object.hasOwn(defaults,k))) return null;
        const plan = {...defaults,...p};
        if (!['png','webp','jpg'].includes(plan.format) || typeof plan.number!=='boolean' ||
            !Number.isInteger(plan.width) || plan.width<1 || plan.width>8192 || !Number.isInteger(plan.quality) || plan.quality<1 ||
            plan.quality>100 || typeof plan.prefix!=='string' || !/^[\p{L}\p{N}_ -]{0,32}$/u.test(plan.prefix)) return null;
        return plan;
    }
    // 只在本机匹配可见条目，既不上传用户插件清单，也不把模型回复当启动命令。
    function suggestTools(content,item) {
        const query = content.toLowerCase().replace(/\s/g,'');
        const terms = [...new Set(query.match(/[a-z0-9]+/g)||[])];
        const pairs = [...new Set(Array.from(query.matchAll(/(?=([\u4e00-\u9fff]{2}))/g),m=>m[1]))];
        const words = [...pairs,...terms].slice(0,64);
        const matches = (cachedPlugins||[]).map(p=>{
            const name = p.name.toLowerCase().replace(/\s/g,'');
            const keys = (p.cardKeywords||'').toLowerCase();
            const score = (name && query.includes(name)?20:0) + words.reduce((n,w)=>n+(name.includes(w)?4:keys.includes(w)?2:0),0);
            return {p,score};
        }).filter(m=>m.score>0).sort((a,b)=>b.score-a.score).slice(0,3);
        for (const {p} of matches) suggestion(item,'查看 '+p.name,()=>p.engine==='python'?window.showPythonDetails(p):openPluginDetails(p));
        return matches.length;
    }
    el('find').onclick=()=>{
        const content=input.value.trim();
        if (!content) {input.focus();return;}
        const item=bubble('assistant','本地匹配 · '+content);
        if (!suggestTools(content,item)) item.textContent='没有找到相关工具。可以试试“合并 PDF”或“图片压缩”。';
    };
    el('send').onclick=()=> {
        if (reading()) {status.textContent='正在读取图片，请稍候。';return;}
        const kind=mode.value,plan=kind==='image',files=attached;
        const content=input.value.trim()||(files.length&&kind==='chat'?'请描述图片并提取其中的文字。':'');
        if (!content || !model.value || busy) return;
        if (files.length&&(kind==='chat'||plan)&&images.wantsRow(content)) {
            if (files.length!==1) {status.textContent='请一次选择一张截图进行删行。';return;}
            images.editRow({file:files[0],goal:content,route:model.value,call,auto:true,
                done:file=>{status.textContent='已另存 · '+file;}}).catch(e=>status.textContent=e.message);
            return;
        }
        task('chat',async()=>{
            const user={role:'user',content};
            const next=plan ? [user] : [...messages.slice(-14),user];
            const item=bubble('user',content+(files.length?' （附图 '+files.length+' 张）':''));
            try {
                const pictures=await images.encode(files);
                if (['tools','python','rust','edit','plan'].includes(kind)) {
                    const request={kind,route:model.value,messages:[user],pictures,repair:el('retry').checked};
                    if (draft) request.previousToken=draft.token;
                    request.multi=el('multi').checked;
                    request.external=el('external').checked;
                    const autoCases=el('auto-cases').checked&&!el('cases').value.trim()&&existing?.kind!=='page';
                    request.trial=(autoCases||el('auto-test').checked)&&existing?.kind!=='page';
                    if (kind==='edit') Object.assign(request,{id:existing.id,digest:existing.digest});
                    if (kind==='plan') {
                        await editor.refresh();
                        status.textContent='正在编排…';
                        editor.plan((await call('flow-plan',request)).flow,files);
                    } else {
                        const d=await call('draft-create',request);
                        if (d.canceled) {item.remove();status.textContent='已取消。';return;}
                        editor.preview(d);
                        continueDraft(d);
                        history.scrollTop=history.scrollHeight;
                        if (autoCases&&!d.check?.blocked) {
                            // 出题失败、取消或尚未核对时都保留新草稿，不能悄悄回退为默认样例。
                            el('cases-panel').open=true;
                            status.textContent='正在生成用例…';
                            try {
                                if (!await suggest()) el('cases-tip').textContent='已取消出题，未运行测试。';
                            } catch(e) {el('cases-tip').textContent='出题失败，已保留草稿。'+e.message;}
                        } else if (request.trial&&!d.check?.blocked) await trial();
                    }
                    attach([]);input.value='';status.textContent='';
                    await sessions.persist();
                    return;
                }
                const {text}=await call('chat',{route:model.value,messages:next,plan,pictures});
                attach([]);
                input.value='';
                status.textContent='';
                if (plan) {
                    let p;
                    try { p=readPlan(text); } catch {}
                    if (!p) { bubble('assistant','未能生成可执行的图片步骤。请说明宽度、格式、质量和命名要求。'); return; }
                    const result=bubble('assistant','建议按宽度 '+p.width+' px 等比缩放 → '+p.format.toUpperCase()+
                        (p.format==='png'?'':'，质量 '+p.quality)+(p.number?' → 顺序编号':'')+(p.prefix?'，前缀 '+p.prefix:'')+' → 另存副本');
                    suggestion(result,'查看并编辑步骤',()=>{if (!running) {if (files.length) paths=files;apply(p);page(true);}});
                } else {
                    messages=[...next,{role:'assistant',content:text.slice(0,20000)}];
                    const result=bubble('assistant',text);
                    if (/图片|缩放|webp|照片/i.test(content)) suggestion(result,'打开图片工作流',()=>{if (!running) {if (files.length) {paths=files;preview();}page(true);}});
                    suggestTools(content,result);
                }
                await sessions.persist();
            } catch (error) {
                item.remove();el('welcome').hidden=!!history.childElementCount;
                throw error;
            }
        });
    };
    input.onkeydown=e=>{ if (!e.isComposing && !e.repeat && e.key==='Enter' && (e.ctrlKey||e.metaKey)) {e.preventDefault();el('send').click();} };
    function settings() {
        return {width:Number(el('width').value),format:el('format').value,quality:Number(el('quality').value),number:el('number').checked,prefix:el('prefix').value.trim()};
    }
    function apply(p) {
        if (running || !p) return;
        for (const name of ['width','quality','prefix','format']) el(name).value=p[name];
        el('number').checked=p.number;
        preview();
    }
    async function preview() {
        const ticket=++revision;
        el('count').textContent=paths.length ? paths.length+' 张图片' : '拖入 PNG、JPEG、BMP、WebP';
        el('quality-label').hidden=el('format').value==='png';
        el('next').hidden=true;
        el('result').textContent=el('preview').textContent='';
        el('run').disabled=true;
        if (!paths.length) return;
        try {
            const result=await call('preview',{paths,settings:settings()});
            if (ticket!==revision) return;
            el('preview').textContent=result.rows.map(row=>require('path').basename(row.source)+'  →  '+row.after).join('\n');
            el('run').disabled=running;
        } catch(error) { if (ticket===revision) el('result').textContent=error.message; }
    }
    function templates() {
        const select=el('templates');select.length=1;
        prefs.templates.forEach((t,i)=>select.add(new Option(t.name,String(i))));
        el('remove').disabled=!select.value;
    }
    templates();
    el('templates').onchange=()=>{
        const value=el('templates').value;
        const t=value===''?null:prefs.templates[value];
        el('remove').disabled=!t;el('template').value=t?.name||'';apply(t?.plan || defaults);
    };
    el('save').onclick=()=>{
        const name=el('template').value.trim();
        if (!name || !readPlan(JSON.stringify(settings()))) {el('result').textContent='请输入模板名并检查参数。';return;}
        const index=prefs.templates.findIndex(t=>t.name===name);
        if (index>=0 && !confirm('更新同名模板？')) return;
        const i=index<0?prefs.templates.length:index;
        prefs.templates[i]={name,plan:settings()};save();templates();el('templates').value=String(i);el('remove').disabled=false;
    };
    el('remove').onclick=()=>{
        if (!el('templates').value || !confirm('删除此模板？')) return;
        prefs.templates.splice(Number(el('templates').value),1);save();templates();el('templates').onchange();
    };
    el('steps').oninput=e=>{if(e.target!==el('files')) preview();};
    el('pick').onclick=()=>el('files').click();
    el('files').onchange=()=>{paths=Array.from(el('files').files,f=>f.path);el('files').value='';preview();};
    el('run').onclick=async()=>{
        if (running) return;
        running=true;
        el('next').hidden=true;
        el('steps').disabled=el('templates').disabled=el('run').disabled=el('save').disabled=el('remove').disabled=true;
        el('stop-flow').hidden=false;
        el('result').textContent='等待选择输出位置…';
        try {
            const result=await call('run',{paths,settings:settings()});
            if (result.outputs?.length) {
                el('next').hidden=false;
                el('next').onclick=()=>window.fileDrop.present(result.outputs);
            }
            el('result').textContent=result.canceled ? '已取消。' : (result.error || '处理完成。')+' 已生成 '+result.completed+' 张图片\n'+result.folder;
        } catch(error) {el('result').textContent=error.message;}
        finally {
            running=false;
            el('steps').disabled=el('templates').disabled=el('run').disabled=el('save').disabled=false;
            el('remove').disabled=!el('templates').value;el('stop-flow').hidden=true;
            loadPlugins(true);
        }
    };
    el('stop-flow').onclick=()=>call('stop-workflow');
    ipc.on('studio:files',(_,files)=>{
        document.querySelector('[data-engine=studio]').click();page(true);
        if (running) {status.textContent='工作流仍在运行，请完成后再添加。';return;}
        paths=files;preview();
    });
    ipc.on('studio:progress',(_,op,n)=>{
        if (op==='install') status.textContent='已下载 '+n+' MB';
        if (op==='run') el('result').textContent='已转换 '+n+' / '+paths.length;
    });
    function openMode(value,id) {
        if (busy) return;
        // 从详情首次进入时以明确选中的程序为准，防止后台恢复上次项目覆盖编辑目标。
        if (!initialized) {initialized=true;refresh('status',false);}
        document.querySelector('[data-engine=studio]').click();
        page(false);mode.value=value;mode.onchange(null,id);input.focus();
    }
    window.actionDesk=window.createActionDesk({call,ipc,editor,engine,model,occupied:()=>busy,develop:(goal,kind)=>{
        const field=el('goal');
        if (busy) throw Error('请等待当前任务完成。');
        if (kind) {
            if (!switchable()) return false;
            return (async()=>{
                const d=await call('draft-create',{kind,route:model.value,messages:[{role:'user',content:goal}],repair:false});
                if (d.canceled) return false;
                document.querySelector('[data-engine=studio]').click();
                sessions.reset();await restore(null);
                mode.value=kind;await mode.onchange();
                page(false);bubble('user',goal);editor.preview(d);continueDraft(d);
                history.scrollTop=history.scrollHeight;
                status.textContent=d.check.label;
                await sessions.persist();
                return true;
            })();
        }
        if (field.value&&field.value!==goal&&!confirm('替换插件设计页中的需求文字？')) return false;
        document.querySelector('[data-engine=studio]').click();
        hub.show('design');
        field.value=goal;field.dispatchEvent(new Event('input'));
        status.textContent='已带入需求。可让 AI 推荐插件类型，或直接设计界面。';
        return true;
    }});
    window.aiSettings=window.createAISettings({el,refresh,cli:()=>cliState[engine.value],initialized:()=>initialized});
    el('runs').onclick=()=>window.actionDesk.open({history:true});
    el('action-entry').onclick=()=>window.actionDesk.open();
    window.studio={redesign:d=>hub.show('design',d),editSource,analyze,exportZip,previewDraft,installDraft,importRust:editor.importRust,dependencies:management.dependencies,installed:async(d,id)=>{
        if (draft?.token===d.token) {
            mode.value='edit';
            await mode.onchange(null,id);
            input.placeholder='继续修改「'+d.name+'」，或切换模式开始新任务';
        } else if (mode.value==='edit'&&existing?.id===id) await targets(id);
        await sessions.persist();
    },open:()=>{if (!initialized) {initialized=true;return refresh('status',true);}},edit:id=>openMode('edit',id),targets};
})();
