window.createStudioEditor=({el,call,ipc,page,bubble,suggestion,model,status})=>{
    const key='sanrenjz.studio.flows.v1';
    let rows=[], gallery=[], steps=[], paths=[], running=false;
    const showError=e=>{status.textContent=e.message;};
    const perform=fn=>async()=>{try { status.textContent='';await fn(); } catch(e){showError(e);} };
    function node(tag,parent,text) {
        const child=document.createElement(tag);
        if (text!==undefined) child.textContent=text;
        parent.append(child);return child;
    }
    function button(parent,text,fn) {
        const b=node('button',parent,text);b.onclick=perform(fn);return b;
    }
    function library() {
        const list=JSON.parse(localStorage.getItem(key)||'[]');
        if (!Array.isArray(list)) throw Error('模板库损坏，保留原记录。');
        return list;
    }
    function label(step) {return rows.find(r=>r.id===step.id)?.label||'缺少插件 · '+step.id;}
    function files(newPaths) {
        paths=newPaths;
        el('selected').textContent=paths.length?paths.length+' 个文件 · '+require('path').basename(paths[0]):'未选择文件';
        el('selected').title=paths.join('\n');
    }
    function compose() {
        const chain=el('chain');chain.replaceChildren();
        if (!steps.length) node('small',chain,'从上方添加步骤，或从模板市场开始。');
        steps.forEach((s,i)=>{
            const line=node('article',chain);
            node('strong',line,(i+1)+' · '+label(s));
            if (s.id==='image') {
                const width=node('input',line);width.type='number';width.min=1;width.max=8192;width.value=s.width;
                width.setAttribute('aria-label','图片宽度');width.oninput=()=>s.width=Number(width.value);
                node('span',line,'px');
                const format=node('select',line);format.setAttribute('aria-label','图片格式');
                for(const f of ['webp','png','jpg']) format.add(new Option(f,f));
                format.value=s.format;format.onchange=()=>s.format=format.value;
            }
            if (s.id==='workbook') window.createSheetFields(line,s);
            const move=n=>{[steps[i],steps[n]]=[steps[n],steps[i]];compose();};
            button(line,'上移',()=>move(i-1)).disabled=i===0;
            button(line,'下移',()=>move(i+1)).disabled=i===steps.length-1;
            button(line,'删除',()=>{steps.splice(i,1);compose();});
            if (s.id==='ai') {
                const edit=node('textarea',line);edit.placeholder='对当前文字执行的指令';edit.maxLength=2000;
                edit.value=s.prompt;edit.oninput=()=>s.prompt=edit.value;
            }
        });
    }
    const draft=()=>({name:el('name').value.trim(),steps});
    function load(flow,inputs=[],text='') {
        if (running) throw Error('请先等待工作流结束。');
        el('name').value=flow.name;steps=structuredClone(flow.steps);
        files(inputs);el('text').value=text;el('log').textContent='';
        compose();page('editor');
    }
    const download=async flow=>{
        if ((await call('flow-export',{flow})).saved) status.textContent='模板已保存。';
    };
    function cards() {
        const box=el('gallery');box.replaceChildren();
        for(const [title,list] of [['精选模板',gallery],['我的模板',library()]]) {
            node('strong',box,title);
            if (!list.length) node('p',box,'在编辑器保存后可在此复用。');
            list.forEach((flow,i)=>{
                const line=node('article',box);
                node('strong',line,flow.name);
                button(line,'使用',()=>load(flow));
                button(line,'下载',()=>download(flow));
                if (list!==gallery) button(line,'删除',()=>{
                    if (!confirm('删除本机模板？')) return;
                    list.splice(i,1);localStorage.setItem(key,JSON.stringify(list));cards();
                });
                node('small',line,flow.steps.map(label).join(' → '));
            });
        }
    }
    function jobs(list) {
        el('editor-tab').lastChild.textContent='工作流编辑器'+(list.some(j=>j.count)?' · 待办':'');
        const box=el('jobs');box.replaceChildren();
        for (const job of list) {
            const line=node('article',box);
            node('span',line,job.label+' · '+job.status);
            if (job.count) button(line,'查看待办 ('+job.count+')',async()=>{
                if (running) return;
                const r=await call('flow-take',{id:job.id});load(r.flow,r.paths);
            });
            button(line,'停用',()=>call('flow-remove',{id:job.id}));
        }
    }
    ipc.on('studio:jobs',(_,list)=>jobs(list));
    const refresh=perform(async()=>{
        const data=await call('flow-list');
        rows=data.rows;gallery=data.gallery;
        const action=el('action'),previous=action.value;
        action.replaceChildren();
        for (const row of rows) action.add(new Option(row.label,row.id));
        if (rows.some(r=>r.id===previous)) action.value=previous;
        jobs(data.jobs);compose();cards();
    });
    el('add').onclick=perform(()=>{
        if (steps.length>=16) throw Error('每个工作流最多 16 步。');
        const id=el('action').value;
        if (!id) return;
        steps.push(id==='workbook'?{id,format:'xlsx',sheet:'',key:'',trim:false}:id==='ai'?{id,prompt:''}:id==='image'?{id,width:1200,format:'webp'}:{id});
        compose();
    });
    el('new').onclick=perform(()=>load({name:'我的工作流',steps:[]}));
    el('choose').onclick=perform(async()=>{
        const r=await call('flow-files');if (!r.canceled) files(r.paths);
    });
    el('reset-files').onclick=()=>files([]);
    el('store').onclick=perform(async()=>{
        const {flow}=await call('flow-validate',{flow:draft()});
        const list=library(),index=list.findIndex(t=>t.name===flow.name);
        if (index>=0&&!confirm('更新同名模板？')) return;
        list[index>=0?index:list.length]=flow;
        localStorage.setItem(key,JSON.stringify(list));cards();status.textContent='已保存到模板市场 · 我的模板。';
    });
    el('export').onclick=perform(()=>download(draft()));
    el('import').onclick=perform(async()=>{
        const r=await call('flow-import');if (r.flow) load(r.flow);
    });
    el('when').onchange=()=>el('time').hidden=el('when').value==='watch';
    el('schedule').onclick=perform(async()=>{
        const result=await call('flow-schedule',{flow:draft(),paths,watch:el('when').value==='watch',time:el('time').value,auto:el('auto').checked});
        if (result.id) status.textContent='触发器已启用。';
    });
    el('execute').onclick=perform(async()=>{
        if (running) return;
        running=true;
        el('cancel').hidden=false;el('log').textContent='等待确认…';
        const controls=[...el('editor').querySelectorAll('button,input,textarea,select')].filter(n=>!n.disabled&&n!==el('cancel'));
        controls.forEach(n=>n.disabled=true);
        try {
            const r=await call('flow-run',{flow:draft(),paths,text:el('text').value,route:model.value});
            el('log').textContent=r.canceled?'已取消':r.log.join(' → ')+'\n'+r.text+'\n'+r.files.join('\n');
        } catch(e) {el('log').textContent+='\n'+e.message;}
        finally {running=false;controls.forEach(n=>n.disabled=false);el('cancel').hidden=true;}
    });
    el('cancel').onclick=perform(()=>call('stop-workflow'));
    ipc.on('studio:progress',(_,op,value)=>{if(running && op==='flow-run') el('log').textContent=value;});
    function preview(d) {
        const python=d.kind==='python',rust=d.kind==='rust';
        const card=bubble('assistant',d.name+' · '+(python?'Python 程序':rust?'Rust 程序':'效率工具')+'\n'+d.description+
            '\n'+(python||rust?'本机代码可以访问文件和系统，请核对后再运行。':'仅在信任下方源码时安装。'));
        card.dataset.token=d.token;
        if (d.check) node('p',card,'第 '+d.round+' 稿 · '+(d.repaired?'已自动修复并复查 · ':'')+d.check.label);
        if (d.imports?.length) node('p',card,'候选依赖 · '+d.imports.join('、')+' · 可在分析依赖中核对');
        if (d.before) {
            if (d.changes) {
                node('p',card,'原生页面具有本机权限，更新插件可能覆盖本地改动。请核对每处变化。');
                for (const change of d.changes) node('pre',card,'− '+change.from+'\n＋ '+change.to);
            }
            const previous=node('details',card);
            node('summary',previous,'修改前 · '+d.before.length+' 字符');
            node('pre',previous,d.before);
        }
        const detail=node('details',card);
        node('summary',detail,'查看源码 · '+(python?'main.py':rust?'main.rs':'index.html'));
        node('pre',detail,d.source);
        for (const file of d.files||[]) {
            const part=node('details',card);
            node('summary',part,'sjz_parts/'+file.name+' · '+file.source.length+' 字符');
            node('pre',part,file.source);
        }
        const extras=[];
        function extra(text,fn,cls) {
            const b=button(card,text,fn);
            b.dataset.draft=d.token;
            b.className=cls;
            extras.push(b);
        }
        function actions() {
            if (d.kind==='page') return;
            if (d.design) extra('调整布局',()=>window.studio.redesign(d.design),'studio-redesign');
            extra('编辑源码',()=>window.studio.editSource(d),'studio-code');
            if (python||rust) extra('分析依赖',()=>window.studio.analyze(d),'studio-analyze');
            if (!d.check?.blocked) extra('导出 ZIP',()=>window.studio.exportZip(d),'studio-zip');
        }
        if (d.check?.blocked) {actions();return;}
        const install=button(card,d.id?'备份并应用修改':'确认安装到'+(python?' Python 程序':rust?' Rust 程序':'效率工具'),async()=>{
            install.disabled=true;
            let result;
            try { result=await window.studio.installDraft(d.token); }
            catch(e) {install.disabled=false;throw e;}
            install.remove();view.remove();extras.forEach(b=>b.remove());
            node('p',card,(result.updated?'已备份并更新 · ':'已安装 · ')+result.folder);
            await window.studio.installed(d,result.id);
            button(card,'打开 '+d.name,async()=>{
                const r=await ipc.invoke('unified:run',result.id);
                if (!r.success) throw Error(r.error||'请在程序页检查运行环境与依赖。');
            });
            button(card,'继续修改',()=>window.studio.edit(result.id));
            if (d.kind!=='page') button(card,'导出 ZIP',()=>window.studio.exportZip({id:result.id,digest:result.digest}));
            await loadPlugins(true);
            el('history').scrollTop=el('history').scrollHeight;
        });
        install.dataset.draft=d.token;
        install.className='primary';
        const view=button(card,python?'预览 Python 窗口':rust?'预览输入与输出':d.kind==='page'?'预览内联页面':'交互预览',()=>window.studio.previewDraft(d));
        view.dataset.draft=d.token;
        view.className='studio-preview';
        actions();
        if (d.previewError) node('p',card,d.previewError);
    }
    async function importRust() {
        const dialog=document.getElementById('rust-import');
        try {
            const d=await call('draft-rust');
            if (d.canceled) return;
            document.getElementById('rust-name').textContent=d.name;
            document.getElementById('rust-source').textContent=d.source;
            dialog.returnValue='';
            dialog.onclose=async()=>{
                document.getElementById('rust-source').textContent='';
                if (dialog.returnValue!=='save') return;
                try {
                    await call('draft-install',{token:d.token});
                    document.getElementById('search-box').value='';
                    await loadPlugins(true);
                    document.querySelector('[data-engine=rust]').click();
                    showNotification('已添加 Rust 程序','双击卡片即可编译运行。','success');
                } catch (e) {showNotification('添加失败',e.message,'error');}
            };
            dialog.showModal();
        } catch(e) {showNotification('添加失败',e.message,'error');}
    };
    files([]);
    return {hasDraft:()=>!!(steps.length||paths.length||el('text').value||el('name').value!==el('name').defaultValue),load,refresh,preview,importRust,plan:(flow,inputs=[])=>{
        const item=bubble('assistant','待确认 · '+flow.name+'\n'+flow.steps.map(label).join(' → '));
        suggestion(item,'检查并编辑步骤',perform(()=>load(flow,inputs)));
    }};
};
