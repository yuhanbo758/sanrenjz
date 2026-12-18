window.createActionLibrary=({box,call,el,status,load,material,develop,locked})=>{
    const tools=document.createElement('nav'),panel=document.createElement('section');
    tools.id='desk-tools';panel.id='desk-panel';panel.hidden=true;
    box.querySelector('header').after(tools,panel);
    const node=(parent,tag,text)=>{
        const n=document.createElement(tag);
        if (text!==undefined) n.textContent=text;
        parent.append(n);return n;
    };
    let view='',version=0,timer,reading=false;
    function button(parent,text,action) {
        const b=node(parent,'button',text);
        b.onclick=async()=>{
            if (locked()||b.disabled) return;
            b.disabled=true;
            try {await action();}
            catch(e) {status(e.message);}
            finally {if (!locked()) b.disabled=false;}
        };
        return b;
    }
    function close() {
        version++;view='';panel.hidden=true;panel.replaceChildren();
        clearInterval(timer);timer=null;
        for (const b of tools.children) b.setAttribute('aria-pressed','false');
    }
    function row(name,info) {
        const line=node(panel,'article'),left=node(line,'div');
        node(left,'strong',name);node(left,'small',info);
        return line;
    }
    async function history(ticket) {
        const data=await call('flow-history');
        if (ticket!==version) return;
        panel.replaceChildren();
        const top=node(panel,'article');
        node(top,'small',data.warning||'最近 30 次手动运行 · 本机加密保存步骤及指令，不保存输入材料。');
        if (!data.items.length) node(panel,'p','完成首次操作后，在这里换一批材料复用方案。');
        else button(top,'清空',async()=>{
            if (!confirm('清空运行记录和重试输入？不会改动文件或已保存的模板。')) return;
            await call('flow-history-clear');await history(ticket);
        });
        for (const item of data.items) {
            const {id,name,state,done,labels,count,time}=item;
            const line=row(name+' · '+state+' '+done+'/'+labels.length,
                new Date(time).toLocaleString()+' · '+(item.duration/1000).toFixed(1)+' 秒'+(count?' · '+count+' 个文件':'')+' · '+labels.map((s,i)=>(i<done?'✓ ':i===done?'× ':'')+s).join(' → '));
            if (done<labels.length) line.className='interrupted';
            if (item.retry) button(line,'从第 '+(done+1)+' 步继续',async()=>{
                if (!confirm('将本次失败步骤的输入和剩余步骤载入编辑器。请核实是否已生成部分文件或调用外部程序，再决定是否执行。')) return;
                const data=await call('flow-history-retry',{id});
                if (ticket===version) await load(data,true);
            }).title='仅保留最近 5 次失败输入，30 分钟后或退出程序时失效';
            button(line,'复用',async()=>{
                const data=await call('flow-history-use',{id});
                if (ticket===version) await load(data,false);
            });
            button(line,'删除',async()=>{await call('flow-history-delete',{id});await history(ticket);});
        }
    }
    async function clips(ticket) {
        const top=node(panel,'article'),label=node(top,'label'),opt=node(label,'input');
        opt.type='checkbox';label.append(' 此面板打开时记录新复制内容');
        const tip=node(panel,'small','只存内存，最多 20 条。请勿复制敏感信息，退出应用即清空。');
        const list=node(panel,'div');
        function draw(data) {
            if (version!==ticket||data.unchanged) return;
            list.replaceChildren();
            if (!data.items.length) node(list,'p','复制文字或图片，然后点“读取当前”。');
            for (const item of data.items) {
                const line=node(list,'article');
                if (item.thumb) node(line,'img').src=item.thumb;
                const info=node(line,'div');
                node(info,'strong',item.kind);node(info,'small',item.summary);
                button(line,item.thumb?'另存并处理':'使用',async()=>{
                    if (el('text').value&&!confirm('替换当前输入材料？')) return;
                    const r=await call('flow-clip-use',{id:item.id});
                    if (ticket===version&&!r.canceled) {close();await material(r);}
                });
                button(line,'删除',async()=>draw(await call('flow-clip-delete',{id:item.id})));
            }
        }
        async function read(mode) {
            if (reading||locked()||ticket!==version||!box.open||document.hidden&&mode==='poll') return;
            reading=true;
            try {
                const data=await call('flow-clip-capture',{mode});
                if (!data.unchanged) tip.textContent='仅保存在内存，退出应用即清空。请勿复制敏感信息。';
                draw(data);
            } catch(e) {tip.textContent=e.message;}
            finally {reading=false;}
        }
        button(top,'读取当前',()=>read('manual'));
        button(top,'清空',async()=>draw(await call('flow-clip-clear')));
        opt.onchange=()=>{
            clearInterval(timer);
            if (opt.checked) {
                read('prime');
                timer=setInterval(()=>read('poll'),1200);
            }
        };
        draw(await call('flow-clip-list'));
    }
    function guide() {
        node(panel,'small','选一份样例，核对步骤后再执行。可直接复制结果，或转到编辑器保存为模板。');
        for (const [name,kind,text] of [
            ['清理重复名单','文本',' 小林 \n陈晨\n小林\n\n 陈晨 \n赵一'],
            ['整理 JSON','JSON','{"项目":"三人聚智","状态":["在用","待整理"]}'],
            ['表格转 CSV','表格','编号\t城市\n001\t杭州\n002\t南京']
        ]) button(panel,name,()=>{
            if (el('text').value&&!confirm('使用示例替换输入框里的文字？')) return;
            close();return material({kind,text});
        });
        node(panel,'p','拖入表格可按列去重，拖入图片可批量转换。需要更多功能时，把需求带到插件开发。');
    }
    for (const [key,title,render] of [['history','运行记录',history],['clips','剪贴板',clips],['guide','试用样例',guide]]) {
        const b=button(tools,title,async()=>{
            const hide=view===key;
            close();if (hide) return;
            panel.hidden=false;view=key;b.setAttribute('aria-pressed','true');
            await render(version);
        });
        b.id='desk-'+key;
    }
    const create=button(tools,'开发新工具',()=>{
        const hide=view==='develop';close();if (hide) return;
        view='develop';panel.hidden=false;create.setAttribute('aria-pressed','true');
        node(panel,'small','只将下方需求发送给当前模型，生成可审查的草稿，不附加正文、文件或以往对话。不会自动安装。');
        const types=node(panel,'article');
        for (const [title,kind] of [['生成效率工具','tools'],['生成 Python','python'],['生成 Rust','rust'],['先设计界面','']])
            button(types,title,()=>develop(el('goal').value.trim(),kind));
    });
    create.id='desk-develop';
    return {close,history:()=>{if (view!=='history') el('history').click();}};
};
