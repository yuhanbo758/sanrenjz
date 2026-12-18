window.createStudioManagement=({call,ipc,el,refresh})=>{
    const node=(tag,parent,text)=>{
        const n=document.createElement(tag);
        if (text!==undefined) n.textContent=text;
        parent.append(n);return n;
    };
    const dialog=node('dialog',document.body);
    dialog.id='studio-management';
    const header=node('header',dialog),title=node('strong',header),close=node('button',header,'关闭');
    const body=node('section',dialog),status=node('p',dialog),actions=node('footer',dialog);
    status.setAttribute('role','status');
    const stop=node('button',dialog,'停止环境操作');
    stop.hidden=true;
    stop.onclick=()=>call('draft-env-cancel');
    let working=false;
    dialog.oncancel=e=>{if (working) e.preventDefault();};
    close.onclick=()=>dialog.close();
    dialog.onclose=()=>{body.replaceChildren();actions.replaceChildren();};
    ipc.on('studio:progress',(_,op,value)=>{if (dialog.open&&op.startsWith('draft-env-')) status.textContent=value;});
    async function task(fn,environment=true) {
        if (working) return;
        working=true;close.disabled=true;stop.hidden=!environment;
        actions.inert=body.inert=true;
        status.textContent='正在处理…';
        try {await fn();if (status.textContent==='正在处理…') status.textContent='';}
        catch(e) {status.textContent=e.message;}
        finally {working=false;actions.inert=body.inert=close.disabled=false;stop.hidden=true;}
    }
    function open(label) {
        title.textContent=label;status.textContent='';
        body.replaceChildren();actions.replaceChildren();
        dialog.showModal();
    }
    function action(text,fn,primary=false,environment=true) {
        const b=node('button',actions,text);
        if (primary) b.className='primary';
        b.onclick=()=>task(fn,environment);
        return b;
    }
    async function list(target,recheck) {
        const params=typeof target==='string'?{id:target}:{token:target.token};
        const p=await call('draft-env-list',params);
        const py=p.kind==='python';
        body.replaceChildren();actions.replaceChildren();
        title.textContent=p.name+' · 独立依赖';
        node('h3',body,p.dir?'已启用独立环境':py?'当前使用共享 Python':'当前只使用 Rust 标准库');
        node('pre',body,p.base+(p.dir?'\n'+p.dir:''));
        node('p',body,py?'每行一个 PyPI 包，仅支持有对应 wheel 的依赖。可留空创建干净环境。程序自身的 requirements.txt 仍在启动时检查。':'每行填写一个 Cargo 包。完整三段版本号为精确锁定。首次下载并构建，运行时离线使用。');
        const specs=node('textarea',body);
        specs.rows=6;specs.maxLength=4000;specs.value=p.spec;
        specs.placeholder=py?'例如\nrequests==2.32.5\npillow':'例如\nitoa=1.0.15\nregex=1';
        specs.setAttribute('aria-label','依赖清单');
        if (target?.id) node('p',body,'当前草稿与已安装版本共用同一插件环境，切换后已安装版本也会使用新环境。');
        node('p',body,p.issue||('本地识别的候选导入名 · '+(p.names?.join('、')||'暂未发现')+'。请核对包名和版本，动态导入或同名模块可能识别不准。'));
        const analyze=ai=>async()=>{
            if (ai&&!el('model').value) throw Error('请先打开“AI 与工作流”选择模型，再分析依赖。');
            const r=await call('draft-env-analyze',{...params,text:specs.value,ai,route:el('model').value});
            if (r.canceled) {status.textContent='已取消分析。';return;}
            specs.value=r.spec;
            status.textContent=r.added.length?'已补充 '+r.added.join('、')+'，请核对后创建环境。':'没有新增建议，原有清单已保留。';
        };
        const apply=op=>async()=>{
            const r=await call('draft-env-'+op,{...params,text:specs.value});
            if (r.canceled) {status.textContent='已取消。';return;}
            if (recheck) {
                try {await recheck();dialog.close();return;}
                catch(e) {status.textContent='环境已更新，复查失败。'+e.message;return;}
            }
            await list(target);status.textContent='已更新。下次启动时生效。';
        };
        if (p.dir) action(py?'切回共享 Python':'切回标准库',apply('reset'));
        action(p.dir?'重建并切换':'创建独立环境',apply('apply'),true);
        action('本地补全',analyze(false));
        action('AI 分析依赖',analyze(true));
    }
    function versions(p) {
        open(p.name+' · 版本历史');
        task(async()=>{
            const h=await call('draft-history',{id:p.id});
            node('p',body,'当前版本 '+h.digest.slice(0,10)+' · 保留最近 20 份入口及工作室模块快照。恢复前也会备份。');
            if (!h.versions.length) {node('p',body,'还没有历史版本。首次应用修改后会自动保留原版。');return;}
            const select=node('select',body);
            select.setAttribute('aria-label','历史版本');
            for (const v of h.versions) select.add(new Option(new Date(v.time).toLocaleString()+' · '+v.key.slice(0,10)+' · '+v.size+' B'+(v.key===h.digest?'（与当前相同）':''),v.key));
            const grid=node('div',body);grid.className='studio-diff';
            let preview;
            const restore=action('恢复所选版本',async()=>{
                const result=await call('draft-restore',{id:p.id,digest:preview.digest,key:select.value});
                if (result.updated) {dialog.close();await refresh(p.id);}
                else status.textContent='已取消。';
            },true,false);
            async function compare() {
                restore.disabled=true;
                grid.replaceChildren();
                preview=await call('draft-history',{id:p.id,key:select.value});
                if (preview.digest!==h.digest) throw Error('当前源码已变化，请重新打开版本历史。');
                const old=preview.source.split('\n'),current=preview.current.split('\n');
                let start=0,end=0;
                while(start<old.length&&old[start]===current[start]) start++;
                while(end<Math.min(old.length,current.length)-start&&old.at(-1-end)===current.at(-1-end)) end++;
                for (const [label,lines] of [['所选版本',old],['当前版本',current]]) {
                    const col=node('div',grid);
                    node('strong',col,label+' · '+lines.length+' 行');
                    const pre=node('pre',col);
                    node('span',pre,lines.slice(0,start).join('\n')+(start?'\n':''));
                    const mark=node('mark',pre,lines.slice(start,lines.length-end).join('\n'));
                    node('span',pre,end?'\n'+lines.slice(-end).join('\n'):'');
                    pre.scrollTop=Math.max(0,mark.offsetTop-pre.offsetTop-40);
                }
                restore.disabled=select.value===h.digest;
                status.textContent=restore.disabled?'源码一致。':'高亮显示首个到最后一个差异之间的内容。';
            }
            select.onchange=()=>task(compare,false);
            await compare();
        },false);
    }
    return {versions,dependencies:(target,recheck)=>{open('独立依赖');task(()=>list(target,recheck));}};
};
