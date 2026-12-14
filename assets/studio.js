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
    root.querySelectorAll('.studio-nav [aria-pressed],[data-example]').forEach((button,i)=>{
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
    const management=window.createStudioManagement({call,ipc,el,refresh:targets});
    function continueDraft(d) {
        draft=d;
        el('round').hidden=!d;
        el('round').querySelector('strong').textContent=d?d.name+' · 第 '+d.round+' 稿 · 下一条将在此稿上修改':'';
        if (d) input.focus();
    }
    el('detach').onclick=()=>continueDraft(null);
    el('versions').onclick=()=>management.versions(existing);
    let messages = [], paths = [], ready = false, initialized = false, busy = false, running = false, revision = 0;
    async function call(op, data={}) {
        const result = await ipc.invoke('studio:request',op,{engine:engine.value,...data});
        if (result.error && !result.folder) throw new Error(result.error);
        return result;
    }
    function page(flow) {
        const selected=typeof flow==='string'?flow:flow?'flow':'chat';
        for (const id of ['chat','flow','editor','market']) {
            el(id).hidden=id!==selected;
            el(id+'-tab').setAttribute('aria-pressed',String(id===selected));
        }
        if (['editor','market'].includes(selected)) editor.refresh();
    }
    function clear() {
        continueDraft(null);
        call('draft-clear').catch(()=>{}); messages = []; history.replaceChildren(); el('welcome').hidden=false;
    }
    function buttons() {
        for (const id of ['engine','model','refresh','install','connect','clear','mode','input','find','target','test','undo','retry','sample-run']) el(id).disabled = busy;
        el('send').disabled = busy || !ready || !model.value || (el('mode').value==='edit'&&!existing);
        el('test').disabled=busy||!existing;
        el('undo').disabled=busy||!existing?.undo;
        el('versions').disabled=busy||!existing;
        el('detach').disabled=busy;
        el('project-name').textContent=existing?existing.name:'选择要开发的插件';
        el('project').querySelector('p').textContent=existing?'当前入口 · '+existing.digest.slice(0,10)+'  /  修改前自动保存版本':'选择下方插件，核对源码后再描述要做的修改。';
        history.querySelectorAll('button[data-draft]').forEach(b=>b.disabled=busy);
    }
    async function task(op, action) {
        if (busy) return;
        busy = true; buttons();el('stop').dataset.task=op;
        el('stop').hidden = !['chat','install','check','sample'].includes(op);
        status.textContent = ({status:'正在检测本机 CLI…',models:'正在读取已连接模型…',chat:'正在等待回复…',check:'正在检查…',sample:'正在试运行…',restore:'等待确认恢复…',install:'等待确认并下载安装…'})[op];
        try { await action(); }
        catch (error) { status.textContent=error.message; }
        finally { busy=false; el('stop').hidden=true; buttons(); }
    }
    function refresh(op='status') {
        return task(op,async()=>{
            const result = await call(op);
            if (result.canceled) { status.textContent='已取消。'; return; }
            const codex = engine.value==='codex';
            if (op!=='models') {
                ready = !!result.version;
                el('login').hidden = !result.login;
                el('command').textContent = result.login || '';
                el('version').textContent=ready ? result.source+' · '+result.version : '未找到 CLI';
                el('install').hidden=ready || !result.available;
                el('install').textContent='一键安装 '+(result.installVersion || '');
                el('connect').hidden=codex || !ready;
                el('help').textContent=codex ? '默认使用 Codex 登录，也可选共享目录的 Responses 模型。其他接口请选择 OpenCode。' :
                    '使用共享文本模型，或读取本机 OpenCode 已连接的模型。';
            }
            const before = model.value;
            model.replaceChildren();
            if (codex) model.add(new Option('Codex 登录 · 默认模型','default'));
            for (const m of result.models) model.add(new Option(m.label,m.id));
            const choice = prefs[engine.value] || result.models.find(m=>m.selected)?.id;
            if (choice) model.value=choice;
            if (before && before!==model.value) clear();
            status.textContent = !ready ? (result.available ? '按需安装到应用目录，现有全局环境不变。' : '请手动安装后刷新。') :
                !model.value ? '请选择可用模型。已有选择失效时不会自动改用其他模型。' : '';
            if (!model.value) model.add(new Option('请选择模型',''),0);
            if (!model.value) model.selectedIndex=0;
        });
    }
    engine.onchange = () => { clear(); model.replaceChildren(); ready=false; prefs.engine=engine.value; save(); refresh(); };
    model.onchange = () => { clear(); prefs[engine.value]=model.value; save(); status.textContent=''; buttons(); };
    el('clear').onclick=()=>{clear();input.value='';status.textContent='';};
    el('refresh').onclick=()=>refresh();
    el('connect').onclick=()=>refresh('models');
    el('install').onclick=()=>refresh('install');
    el('stop').onclick=()=>call(el('stop').dataset.task==='sample'?'stop-workflow':'cancel');
    el('providers').onclick=async()=>{
        try {
            const result = await ipc.invoke('unified:run','tools:sanrenjz.tools-ai',{features:[]});
            if (!result.success) throw new Error();
            status.textContent='在 AI 助手中点「供应商」，保存配置后回到这里刷新。';
        } catch {status.textContent='请先安装 AI 助手插件。';}
    };
    el('chat-tab').onclick=()=>page(false);
    el('flow-tab').onclick=()=>page(true);
    const editor=window.createStudioEditor({el,call,ipc,page,bubble,suggestion,model,status});
    for (const id of ['market','editor']) el(id+'-tab').onclick=()=>page(id);
    const mode=el('mode');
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
            el('existing-source').textContent=data.source;
            el('sample').hidden=!existing.sample;
            el('diagnostic').textContent='检查仅在本地进行。发送修改需求时，所选模型会收到这份入口源码。';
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
        if (r.updated) {await targets(id);status.textContent='已恢复上一个版本。';}
        else status.textContent='已取消。';
    });
    mode.onchange=async(event,id)=>{
        continueDraft(null);
        el('project').hidden=el('existing').hidden=mode.value!=='edit';
        el('find').hidden=mode.value!=='chat';
        el('retry-label').hidden=!['tools','python','rust','edit'].includes(mode.value);
        const loading=mode.value==='edit'?targets(id):null;
        if (!loading) {selection++;existing=null;el('existing-source').textContent='';buttons();}
        el('mode-help').textContent=({chat:'',tools:'离线 HTML 工具 · 先预览再安装',python:'标准库 Tkinter 窗口 · 先预览再安装',
            rust:'标准库 Rust · 本机编译检查',edit:'可连续修改草稿，确认后再应用',plan:'向所选模型发送可见插件和操作名称',image:'生成可修改的图片步骤'})[mode.value];
        el('send').textContent=mode.value==='chat'?'发送':mode.value==='edit'?'生成修改稿':'生成';
        input.placeholder=({chat:'描述问题，或从上方选择一个任务…',tools:'例如：制作一个文本行去重和统计工具',python:'例如：生成一个带清空按钮的单位换算器',
            rust:'例如：统计输入文字的行数和单词数',edit:'描述要修改的功能，或先点本地检查',plan:'例如：把图片缩放到 1200 像素，转成 WebP 再校验',image:'描述宽度、格式和编号规则'})[mode.value];
        await loading;
    };
    function example(button) {
        if (busy && !el('stop').hidden) return;
        page(false);
        mode.value=button.dataset.mode||(button.hasAttribute('data-plan')?'image':'chat');mode.onchange();
        input.value=button.dataset.example;
        input.focus();
    }
    root.querySelectorAll('[data-example]').forEach(b=>b.onclick=()=>example(b));
    el('generate').onclick=()=>example(root.querySelector('[data-plan]'));
    function bubble(role, content) {
        const item = document.createElement('article');
        item.className = role;
        item.textContent=content;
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
        const content=input.value.trim();
        if (!content || !model.value || busy) return;
        const kind=mode.value,plan=kind==='image';
        task('chat',async()=>{
            const user={role:'user',content};
            const next=plan ? [user] : [...messages.slice(-14),user];
            const item=bubble('user',content);
            try {
                if (['tools','python','rust','edit','plan'].includes(kind)) {
                    const request={kind,route:model.value,messages:[user],repair:el('retry').checked};
                    if (draft) request.previousToken=draft.token;
                    if (kind==='edit') Object.assign(request,{id:existing.id,digest:existing.digest});
                    if (kind==='plan') {
                        await editor.refresh();
                        status.textContent='正在编排…';
                        editor.plan((await call('flow-plan',request)).flow);
                    } else {
                        const d=await call('draft-create',request);
                        if (d.canceled) {item.remove();status.textContent='已取消。';return;}
                        editor.preview(d);
                        continueDraft(d);
                        history.scrollTop=history.scrollHeight;
                    }
                    input.value='';status.textContent='';
                    return;
                }
                const {text}=await call('chat',{route:model.value,messages:next,plan});
                input.value='';
                status.textContent='';
                if (plan) {
                    let p;
                    try { p=readPlan(text); } catch {}
                    if (!p) { bubble('assistant','未能生成可执行的图片步骤。请说明宽度、格式、质量和命名要求。'); return; }
                    const result=bubble('assistant','建议按宽度 '+p.width+' px 等比缩放 → '+p.format.toUpperCase()+
                        (p.format==='png'?'':'，质量 '+p.quality)+(p.number?' → 顺序编号':'')+(p.prefix?'，前缀 '+p.prefix:'')+' → 另存副本');
                    suggestion(result,'查看并编辑步骤',()=>{if (!running) {apply(p);page(true);}});
                } else {
                    messages=[...next,{role:'assistant',content:text.slice(0,20000)}];
                    const result=bubble('assistant',text);
                    if (/图片|缩放|webp|照片/i.test(content)) suggestion(result,'打开图片工作流',()=>page(true));
                    suggestTools(content,result);
                }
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
        if (busy && !el('stop').hidden) return;
        document.querySelector('[data-engine=studio]').click();
        page(false);mode.value=value;mode.onchange(null,id);input.focus();
    }
    document.getElementById('rust-generate').onclick=()=>openMode('rust');
    window.studio={dependencies:management.dependencies,installed:async(d,id)=>{
        if (draft?.token===d.token) {
            mode.value='edit';
            await mode.onchange(null,id);
            input.placeholder='继续修改「'+d.name+'」，或切换模式开始新任务';
        } else if (mode.value==='edit'&&existing?.id===id) await targets(id);
    },open:()=>{if (!initialized) {initialized=true;refresh();}},edit:id=>openMode('edit',id),targets};
})();
