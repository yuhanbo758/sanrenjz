window.createStudioSessions=({el,call,engine,model,prefs,save,getState,restore,task,status})=>{
    const select=el('projects');
    let current=null,listVersion=0;
    const request=(op,data={})=>call('draft-project-'+op,{route:model.value,project:current?.id,revision:current?.revision,...data});
    function selectProject(p) {
        current=p;
        prefs.lastProject=p?.id||'';
        save();
        select.value=prefs.lastProject;
        el('rename').disabled=el('delete').disabled=!p;
    }
    function render(items) {
        select.replaceChildren(new Option('本地项目 · 选择历史对话',''));
        for(const p of items) {
            const opt=new Option(p.title,p.id);
            opt.title=new Date(p.time).toLocaleString()+' · '+p.title;
            select.add(opt);
        }
        select.value=current?.id||'';
    }
    async function load(id) {
        if (!id) return;
        const p=await request('open',{project:id});
        selectProject({id:p.id,revision:p.revision,title:p.title});
        await restore(p);
    }
    async function list(resume=false) {
        // 快速连续切换模型时，上一模型较慢的回复不得覆盖新列表。
        const version=++listVersion;
        if (!model.value) {render([]);return;}
        const {items,unreadable}=await request('list');
        if (version!==listVersion) return;
        render(items);
        if (resume&&items.some(p=>p.id===prefs.lastProject)) await load(prefs.lastProject);
        if (unreadable) status.textContent=unreadable+' 个项目无法解密，已保留原文件。';
    }
    async function persist() {
        const {token,state}=getState();
        if (!state.turns.length) return;
        try {
            const p=await request('save',{state,token,title:state.turns.find(t=>t.role==='user')?.content.slice(0,28)});
            const old=Array.from(select.options).find(o=>o.value===p.id);
            old?.remove();
            const option=new Option(p.title,p.id);
            option.title='已保存 · '+new Date(p.time).toLocaleString();
            select.add(option,1);
            selectProject(p);
        } catch(e) {status.textContent='本次内容尚未保存。'+e.message;}
    }
    select.onchange=()=>{
        if (!select.value) {el('clear').click();return;}
        const id=select.value;
        task('project',async()=>{
            try {await load(id);status.textContent='';}
            finally {select.value=current?.id||'';}
        });
    };
    el('rename').onclick=()=>{
        const dialog=el('title-dialog'),input=el('title');
        input.value=current.title;
        dialog.returnValue='';
        dialog.onclose=()=>{
            if (dialog.returnValue==='save'&&input.value.trim()) task('project',async()=>{
                selectProject(await request('rename',{title:input.value}));
                select.selectedOptions[0].text=current.title;
                status.textContent='已更新项目名。';
            });
        };
        dialog.showModal();input.select();
    };
    el('delete').onclick=()=>{
        if (!current||!confirm('删除“'+current.title+'”的本地对话和草稿？已安装的插件及版本历史会保留。')) return;
        task('project',async()=>{
            await request('delete');
            if (Array.isArray(prefs.pinnedProjects)) prefs.pinnedProjects=prefs.pinnedProjects.filter(id=>id!==current.id);
            select.selectedOptions[0]?.remove();
            selectProject(null);
            await restore(null);
            status.textContent='已删除本地项目。';
        });
    };
    return {persist,list,load,reset(routeChanged=false){
        selectProject(null);
        if (routeChanged) {listVersion++;render([]);}
    },lock(busy){
        select.disabled=busy;
        el('rename').disabled=el('delete').disabled=busy||!current;
    }};
};
