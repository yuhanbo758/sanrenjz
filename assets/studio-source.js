// 每次编辑会话单独编号。校验失败保留上次可用窗口，不让较慢的旧响应覆盖新状态。
window.createStudioLive=(call,button,tip,snapshot)=>{
    let key,timer,revision=0,loading=false;
    function stop() {
        clearTimeout(timer);revision++;
        if (key) call('draft-live-close',{key}).catch(()=>{});
        key=null;
        button.setAttribute('aria-pressed','false');
        button.textContent='实时预览';tip.textContent='';
    }
    function refresh(delay=450) {
        if (!key) return;
        clearTimeout(timer);
        const id=++revision;
        timer=setTimeout(async()=>{
            if (loading) {refresh();return;}
            loading=true;
            try {
                const result=await call('draft-live',{key,...snapshot()});
                if (id===revision) tip.textContent=result.stale?'请重新开启预览。':result.placeholder?
                    '仅预览布局，处理按钮原样返回输入。生成草稿后可试用 AI 逻辑。':'已刷新隔离预览 · 修改后自动更新';
            } catch(e) {if (id===revision) tip.textContent='未刷新 · '+e.message;}
            finally {loading=false;}
        },delay);
    }
    button.onclick=()=>{
        if (key) return stop();
        key=crypto.randomUUID();
        button.setAttribute('aria-pressed','true');
        button.textContent='停止预览';tip.textContent='正在打开隔离预览…';refresh(0);
    };
    return {stop,refresh};
};
window.createStudioSource=({call,model,accept})=>{
    const modal=document.createElement('dialog');
    modal.id='studio-source';
    modal.innerHTML='<header><strong></strong><span></span><button data-act="close">关闭</button></header>'+
        '<div class="source-layout"><aside><b>项目文件</b><nav></nav><form><input aria-label="新模块文件名" placeholder="新模块文件名" maxlength="48"><button>＋ 添加模块</button></form></aside>'+
        '<section><div class="source-tools"><input placeholder="查找文字" aria-label="查找文字"><input placeholder="替换为" aria-label="替换为"><button data-act="find">下一处</button><button data-act="replace">替换</button><button data-act="all">全部替换</button></div>'+
        '<div class="source-code"><pre class="numbers" aria-hidden="true"></pre><div><pre class="paint" aria-hidden="true"></pre><textarea spellcheck="false" autocorrect="off" wrap="off" aria-label="编辑源码"></textarea></div></div>'+
        '<div class="source-info"><span></span><span></span></div></section></div>'+
        '<footer><span role="status"></span><button data-act="live" aria-pressed="false">实时预览</button><button data-act="check">检查代码</button><button data-act="save" class="primary">保存为新稿</button></footer>';
    document.body.append(modal);
    const get=s=>modal.querySelector(s),btn=s=>get('[data-act="'+s+'"]');
    const code=get('textarea'),paint=get('.paint'),nums=get('.numbers'),nav=get('nav'),log=get('footer span');
    const [find,to]=modal.querySelectorAll('.source-tools input');
    let project,items,index,working;
    const live=window.createStudioLive(call,btn('live'),log,()=>({
        token:project.token,id:project.id,digest:project.digest,route:model.value,
        source:items[0].source,files:items.slice(1).map(({name,source})=>({name,source}))
    }));
    const dirty=()=>items.some(item=>item.source!==item.original);
    const close=()=>{if (!working&&(!dirty()||confirm('放弃未保存的源码修改？'))) modal.close();};
    btn('close').onclick=close;
    modal.oncancel=e=>{e.preventDefault();close();};
    modal.onclose=()=>{live.stop();code.value=find.value=to.value='';paint.replaceChildren();items=project=null;};
    function sync() {
        paint.scrollTop=nums.scrollTop=code.scrollTop;
        paint.scrollLeft=code.scrollLeft;
    }
    function cursor() {
        const head=code.value.slice(0,code.selectionStart);
        get('.source-info span').textContent='第 '+head.split('\n').length+' 行，第 '+(head.length-head.lastIndexOf('\n'))+' 列';
    }
    function render() {
        const value=code.value;
        const count=value.split('\n').length;
        nums.textContent=Array.from({length:count},(_,i)=>i+1).join('\n')+'\n';
        // 只用文本节点绘制标记，源码中的标签和事件不能进入宿主 DOM。
        const tokens=/(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b(?:var|let|const|function|return|if|for|in|of|else|while|try|catch|import|export|from|as|class|def|fn|pub|use|mut|mod|match|struct|impl|async|await|true|false|None|True|False|self|new)\b|<\/?[\w-]+)|(\b\d+(?:\.\d+)?\b)/g;
        const fragment=document.createDocumentFragment();
        let at=0;
        for (const match of value.matchAll(tokens)) {
            if (fragment.childNodes.length>12000) break;
            const span=document.createElement('span');
            span.className=match[1]?'comment':match[2]?'literal':match[3]?'keyword':'digit';
            span.textContent=match[0];
            fragment.append(value.slice(at,match.index),span);
            at=match.index+match[0].length;
        }
        fragment.append(value.slice(at)+'\n');
        paint.replaceChildren(fragment);
        get('.source-info span:last-child').textContent=count+' 行 · '+value.length+' 字符';
        get('header span').textContent=dirty()?'有未保存的修改':'本地编辑 · 不调用模型';
        sync();cursor();
    }
    function select(i) {
        index=i;
        nav.replaceChildren();
        items.forEach((file,j)=>{
            const b=document.createElement('button');
            b.textContent=(j?'└ ':'')+file.name;
            b.title=(j?'sjz_parts/':'')+file.name;
            b.setAttribute('aria-pressed',i===j);
            b.onclick=()=>select(j);
            nav.append(b);
        });
        if (items[i].original===undefined) {
            const remove=document.createElement('button');
            remove.textContent='移除此新增模块';
            remove.onclick=()=>{if (!code.value||confirm('移除该模块及本次输入？')) {items.splice(i,1);select(0);live.refresh();}};
            nav.append(remove);
        }
        code.value=items[i].source;
        code.maxLength=i?96000:120000;
        code.scrollTop=code.scrollLeft=0;
        code.setSelectionRange(0,0);render();code.focus();
    }
    code.onscroll=sync;
    code.oninput=()=>{items[index].source=code.value;live.refresh();log.textContent='';render();};
    code.onkeyup=code.onclick=code.onselect=cursor;
    get('form').onsubmit=e=>{
        e.preventDefault();
        const file=get('form input'),name=file.value.trim();
        const ext={tools:['js','css'],python:['py'],rust:['rs']}[project.kind];
        if (items.length>=9||!/^[a-z][a-z0-9_]{0,40}\.[a-z]+$/.test(name)||!ext.includes(name.split('.')[1])||
            /^(con|aux|prn|nul|com\d|lpt\d|preload)\./.test(name)||items.some(i=>i.name===name)) {
            log.textContent='检查名称、重复项和数量。最多 8 个模块，扩展名 '+ext.join(' / ');return;
        }
        items.push({name,source:''});file.value='';select(items.length-1);
        log.textContent='请在新模块中填写代码。';
    };
    btn('find').onclick=()=>{
        if (!find.value) return find.focus();
        const v=code.value,q=find.value;
        let pos=v.indexOf(q,code.selectionEnd);
        if (pos<0) pos=v.indexOf(q);
        if (pos<0) {log.textContent='当前文件未找到匹配。';return;}
        code.focus();code.setSelectionRange(pos,pos+q.length);
        code.scrollTop=Math.max(0,(v.slice(0,pos).split('\n').length-4)*22);
        cursor();sync();
    };
    btn('replace').onclick=()=>{
        if (!find.value||code.value.slice(code.selectionStart,code.selectionEnd)!==find.value) return btn('find').click();
        if (code.value.length-find.value.length+to.value.length>code.maxLength) {log.textContent='替换后超过文件长度限制。';return;}
        code.setRangeText(to.value,code.selectionStart,code.selectionEnd,'end');code.oninput();btn('find').click();
    };
    btn('all').onclick=()=>{
        if (!find.value) return;
        const pieces=code.value.split(find.value),n=pieces.length-1;
        if (code.value.length+n*(to.value.length-find.value.length)>code.maxLength) {log.textContent='替换后超过文件长度限制。';return;}
        code.value=pieces.join(to.value);code.oninput();log.textContent='已替换 '+n+' 处。';
    };
    modal.onkeydown=e=>{
        if (e.isComposing||working) return;
        if (e.ctrlKey||e.metaKey) {
            if (e.key.toLowerCase()==='f') {e.preventDefault();find.select();}
            if (e.key.toLowerCase()==='s') {e.preventDefault();btn('save').click();}
        } else if (e.target===find&&e.key==='Enter') btn('find').click();
        else if (e.target===code&&e.key==='Tab'&&!e.shiftKey) {
            e.preventDefault();code.setRangeText('    ',code.selectionStart,code.selectionEnd,'end');code.oninput();
        }
    };
    async function submit(save) {
        if (working) return;
        working=true;get('.source-layout').inert=true;
        modal.querySelectorAll('button').forEach(b=>b.disabled=true);
        log.textContent='正在检查入口和辅助模块…';
        try {
            const {token,id,digest}=project;
            const r=await call('draft-modify',{token,id,digest,source:items[0].source,
                files:items.slice(1).map(({name,source})=>({name,source})),route:model.value,checkOnly:!save});
            if (!save) {log.textContent=r.check.label;return;}
            modal.close();
            await accept(r);
        } catch(e) {log.textContent=e.message;}
        finally {
            working=false;get('.source-layout').inert=false;
            modal.querySelectorAll('button').forEach(b=>b.disabled=false);
        }
    }
    btn('save').onclick=()=>submit(true);
    btn('check').onclick=()=>submit(false);
    return p=>{
        project=p;
        btn('live').hidden=p.kind!=='tools';
        const name={tools:'index.html',rust:'main.rs',python:'main.py'}[p.kind];
        items=[{name,source:p.source},...(p.files||[])].map(f=>({...f,original:f.source}));
        get('header strong').textContent=p.name+' · 源码编辑';
        get('form').hidden=p.multi===false;
        get('form input').value='';
        get('form input').placeholder={tools:'如 theme.css',python:'如 calc.py',rust:'如 mod.rs'}[p.kind];
        log.textContent='Ctrl+F 查找 · Ctrl+S 保存为新稿';
        modal.showModal();select(0);
    };
};
