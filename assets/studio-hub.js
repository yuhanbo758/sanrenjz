window.createStudioHub=({el,call,model,page,task,status,prefs,save,open,create,startProgram})=>{
    const tabs=[...el('hub').querySelectorAll('[data-view]')];
    const node=(tag,parent,text,cls)=>{
        const n=document.createElement(tag);
        if (text!==undefined) n.textContent=text;
        if (cls) n.className=cls;
        parent.append(n);return n;
    };
    const button=(parent,label,fn,cls)=>{
        const b=node('button',parent,label,cls);
        b.onclick=fn;
        return b;
    };
    let pins=new Set();
    const kinds={tools:'效率工具',python:'Python',rust:'Rust',page:'原生页面'};
    const states={draft:'开发中',failed:'待修复',installed:'已安装',missing:'插件缺失',chat:'对话'};
    const colors={blue:'#4159ce',teal:'#087f76',violet:'#7848bd',orange:'#b95317'};
    const labels={input:'输入文本',run:'开始处理',output:'处理结果',param:'附加文字',flag:'可选项',choice:'下拉选择',note:'说明文字',clear:'清空',table:'结果表格',file:'加载文本文件',sheets:'Excel / CSV 数据',folder:'选择文件夹'};
    const make=type=>({type,label:labels[type],value:type==='choice'?'选项一|选项二':''});
    const canvas=el('canvas'),notice=el('hub-notice'),behavior=el('behavior'),platform=el('platform');
    let view='',items=[],ticket=0,skipped=0,selected=0,drag=null;
    let rows=['input','run','clear','output'].map(make);
    const layout=()=>({kind:platform.value,name:el('app-name').value.trim(),color:el('color').value,rows:structuredClone(rows)});
    const live=window.createStudioLive(call,el('live'),el('live-tip'),()=>({design:layout(),behavior:behavior.value}));
    let undo,suggestion;
    function run(fn,ai=false) {
        task(ai?'chat':'project',async()=>{
            notice.classList.remove('success');
            notice.textContent=ai?'正在等待模型回复…':'正在处理…';
            el('stop-build').hidden=!ai;
            status.textContent='';
            try {await fn();notice.textContent=status.textContent;notice.classList.toggle('success',!!status.textContent&&!status.textContent.includes('失败'));}
            catch(e) {notice.textContent=e.message;status.textContent=e.message;}
            finally {el('stop-build').hidden=true;}
        });
    }
    el('stop-build').onclick=()=>call('cancel');
    function render(){
        const tpl=view==='templates',cards=el('cards'),q=el('query').value.toLowerCase().trim();
        const matches=items.filter(p=>(!el('type').value||p.kind===el('type').value)&&
            (tpl||!el('stage').value||el('stage').value===p.status)&&
            [p.title,p.name,p.description,kinds[p.kind]].join(' ').toLowerCase().includes(q));
        el('hub-info').textContent=(tpl?'本地模板 · 无需调用模型即可生成':'当前模型 · 本地加密项目')+' · '+matches.length+' / '+items.length+
            (skipped?' · '+skipped+' 个项目无法解密，已保留原文件':'');
        cards.replaceChildren();
        if (!matches.length) {
            const empty=node('div',cards,undefined,'hub-empty');
            node('strong',empty,items.length?'没有匹配的项目':'还没有开发项目');
            node('p',empty,items.length?'请尝试其他关键词或筛选条件。':'可以从一个带测试样例的模板开始，也可以自行设计界面。');
            button(empty,items.length?'重置筛选':'浏览插件模板',()=>show(items.length?view:'templates'),'primary');
        }
        if (!tpl) matches.sort((a,b)=>Number(pins.has(b.id))-Number(pins.has(a.id)));
        for (const p of matches) {
            const card=node('article',cards),line=node('div',card,undefined,'hub-labels');
            card.dataset.kind=p.kind;
            node('span',line,kinds[p.kind]||'对话');
            node('small',line,tpl?'内置样例':states[p.status],p.status);
            node('strong',card,p.title||p.name);
            if (tpl) node('p',card,p.description);
            else {
                node('p',card,[p.title!==p.name?p.name:'',p.designed?'可调整布局':'',p.round?'第 '+p.round+' 稿':'',p.installed&&p.round?'已有安装版':'',
                    p.passed?'测试通过':p.failed?'请检查代码或用例':p.cases?p.cases+' 条用例':''].filter(Boolean).join(' · ')||'本地记录');
                node('small',card,'更新于 '+new Date(p.time).toLocaleString('zh-CN',{hour12:false}));
            }
            const footer=node('footer',card);
            if (tpl) {
                if (p.rows.length) button(footer,'调整布局',()=>show('design',{...p,behavior:p.id}));
                button(footer,'使用模板',()=>run(()=>create({template:p.id})),'primary');
            } else {
                button(footer,pins.has(p.id)?'取消置顶':'置顶',()=>{
                    if (pins.has(p.id)) pins.delete(p.id);else pins.add(p.id);
                    prefs.pinnedProjects=[...pins];save();render();
                });
                button(footer,p.failed?'查看并修复':p.round?'继续开发':'打开项目',()=>run(()=>open(p.id)),'primary');
            }
        }
    }
    async function show(next,design){
        const key=++ticket;
        pins=new Set(Array.isArray(prefs.pinnedProjects)?prefs.pinnedProjects:[]);
        if (next!=='design') {live.stop();el('recommendation').hidden=true;}
        view=next;page('hub');
        notice.textContent='';
        tabs.forEach(t=>t.setAttribute('aria-pressed',String(t.dataset.view===next)));
        el('library').hidden=next==='design';
        el('designer').hidden=next!=='design';
        if (next==='design') {
            if (design) {undo=suggestion=null;el('revert-plan').hidden=true;loadDesign(design);}
            draw();
            return;
        }
        const tpl=next==='templates';
        el('query').value=el('type').value=el('stage').value='';
        el('query').placeholder=tpl?'搜索插件模板':'搜索项目或插件名';
        el('stage').hidden=tpl;
        el('type').querySelector('[value=page]').hidden=tpl;
        items=[];el('cards').replaceChildren();el('hub-info').textContent='加载中…';
        try {
            const result=await call(tpl?'draft-catalog':'draft-center',{route:model.value});
            if (key!==ticket) return;
            items=result.items;skipped=result.unreadable||0;render();
        } catch(e) {if(key===ticket) el('hub-info').textContent=e.message;}
    }
    tabs.forEach(t=>t.onclick=()=>show(t.dataset.view));
    el('reload').onclick=()=>show(view);
    el('query').oninput=el('type').onchange=el('stage').onchange=render;
    function loadDesign(spec) {
        el('recommendation').hidden=true;
        rows=structuredClone(spec.rows);
        selected=0;
        platform.value=spec.kind;el('color').value=spec.color;
        el('app-name').value=spec.name;
        behavior.querySelector('[data-template]')?.remove();
        if (!Array.from(behavior.options).some(o=>o.value===spec.behavior)) {
            const option=new Option('模板原逻辑',spec.behavior);
            option.dataset.template='1';behavior.add(option);
        }
        behavior.value=spec.behavior;
        el('goal').value=spec.goal||'';
        behavior.onchange();
    }
    function move(item,to) {
        if (item.type) {
            rows.splice(to,0,make(item.type));
            if (item.type==='sheets') {
                const output=rows.findIndex(r=>r.type==='output');
                if (output>=0) rows[output]=make('table');
                behavior.value='copy';
            }
        }
        else {
            const [row]=rows.splice(item.index,1);
            if (item.index<to) to--;
            rows.splice(to,0,row);
        }
        selected=to;draw();
    }
    function draggable(n,item) {
        n.draggable=true;
        n.ondragstart=e=>{
            drag=item;
            e.dataTransfer.setData('application/x-sjz-field','layout');
            e.dataTransfer.effectAllowed='move';
        };
        n.ondragend=()=>{drag=null;clearMark();};
    }
    const clearMark=()=>canvas.querySelectorAll('.insert-before,.insert-after').forEach(n=>n.classList.remove('insert-before','insert-after'));
    function insertion(e){
        const at=e.target.closest('[data-index]');
        if (!at) return rows.length;
        const rect=at.getBoundingClientRect(),after=e.clientY>rect.top+rect.height/2;
        at.classList.add(after?'insert-after':'insert-before');
        return Number(at.dataset.index)+Number(after);
    }
    canvas.ondragover=e=>{if(drag){e.preventDefault();clearMark();insertion(e);}};
    canvas.ondrop=e=>{if(drag){e.preventDefault();move(drag,insertion(e));drag=null;}};
    function properties(){
        const row=rows[selected];
        for(const id of ['caption','default','up','down','remove-field']) el(id).disabled=!row;
        el('caption').value=row?.label||'';el('default').value=row?.value||'';
        el('default-row').hidden=!['param','choice'].includes(row?.type);
        el('property-tip').textContent=({choice:'用 | 分隔选项，首项为默认值。',file:'多选 UTF-8 文本，合计限 2 MB。',folder:'包含子目录，仅加载支持的文件。',sheets:'按表头合并 XLSX、CSV、TSV，可筛选、去重和导出。',table:'以制表符分列，换行分行。',flag:'默认不勾选。'})[row?.type]||'拖动组件或使用箭头调整顺序。';
        el('up').disabled=selected<=0;el('down').disabled=selected>=rows.length-1;
    }
    function paint() {
        el('live').hidden=platform.value!=='tools';
        if (el('live').hidden) live.stop();else live.refresh();
        canvas.replaceChildren();
        canvas.style.setProperty('--theme',colors[el('color').value]);
        node('h3',canvas,el('app-name').value||'未命名工具');
        rows.forEach((row,i)=>{
            const field=button(canvas,undefined,()=>{selected=i;draw();},'hub-field');
            field.dataset.index=i;field.setAttribute('aria-pressed',String(selected===i));
            draggable(field,{index:i});
            const t=row.type;
            node('span',field,(t==='flag'?'☐  ':'')+row.label,'field-'+t);
            const sample=({input:'在这里输入文字…',param:row.value||'输入参数',output:'处理结果将在这里显示',choice:row.value.split('|')[0]+'   ▾',file:'选择多个文件…',folder:'选择文件夹…',sheets:'工作表　·　筛选列　·　去重方式',table:'列 A　　　列 B　　　列 C'})[t];
            if (sample) node('div',field,sample,'sample');
        });
        if (!rows.length) node('p',canvas,'请从组件栏添加组件。');
    }
    function draw() {
        const box=el('palette');box.replaceChildren();
        const types=new Set(rows.map(r=>r.type));
        for (const [type,label] of Object.entries(labels)) {
            if (platform.value==='python'&&['file','folder','sheets','table'].includes(type)) continue;
            const add=button(box,(types.has(type)?'✓  ':'＋ ')+label,()=>move({type},rows.length));
            add.dataset.field=type;
            // 输出文本与表格互斥，点击另一个即可在原位置切换。
            const other=type==='table'?'output':type==='output'?'table':type==='sheets'?'file':type==='file'?'sheets':null;
            if (other&&types.has(other)) {
                add.title=['file','sheets'].includes(type)?'切换输入格式':'切换输出格式';
                add.onclick=()=>{
                    const at=rows.findIndex(r=>r.type===other);
                    rows.splice(at,1);
                    if (other==='sheets'&&behavior.value==='workbook') behavior.value='copy';
                    move({type},at);
                };
                continue;
            }
            add.disabled=types.has(type);
            if (!add.disabled) draggable(add,{type});
        }
        properties();paint();
    }
    el('caption').oninput=e=>{rows[selected].label=e.target.value;paint();};
    el('default').oninput=e=>{rows[selected].value=e.target.value;paint();};
    el('color').onchange=el('app-name').oninput=paint;
    el('up').onclick=()=>move({index:selected},selected-1);
    el('down').onclick=()=>move({index:selected},selected+2);
    el('remove-field').onclick=()=>{if (rows[selected]?.type==='sheets'&&behavior.value==='workbook') behavior.value='copy';rows.splice(selected,1);selected=Math.max(0,selected-1);draw();};
    platform.onchange=()=>{
        if (platform.value==='python'&&rows.some(r=>['file','folder','sheets','table'].includes(r.type))) {
            if (!confirm('Python 窗口不支持文件和表格组件。移除文件组件并将表格换为文本输出？')) {platform.value='tools';return;}
            rows=rows.filter(r=>!['file','folder','sheets'].includes(r.type)).map(r=>r.type==='table'?make('output'):r);selected=0;
        }
        if (behavior.selectedOptions[0]?.dataset.template) behavior.value='upper';
        behavior.querySelector('[data-template]')?.remove();draw();
    };
    behavior.onchange=()=>live.refresh();
    const recommendation=el('recommendation');
    el('dismiss').onclick=el('goal').oninput=()=>{recommendation.hidden=true;};
    el('recommend').onclick=()=>run(async()=>{
        const goal=el('goal').value.trim();
        recommendation.hidden=true;
        const r=await call('draft-recommend',{goal,route:model.value});
        if (r.canceled) {status.textContent='已取消推荐。';return;}
        recommendation.querySelector('span').textContent=kinds[r.kind]+(r.design?' · 表格合并与清洗':'')+'　'+r.reason;
        recommendation.hidden=false;
        el('adopt').textContent=r.design?'套用表格模板':r.kind==='tools'?'选用效率工具':'转到 '+kinds[r.kind]+' 开发';
        el('adopt').onclick=()=>{
            recommendation.hidden=true;
            if (r.design) {
                undo={...layout(),behavior:behavior.value,goal};
                el('revert-plan').hidden=false;
                suggestion=null;loadDesign(r.design);draw();
                notice.textContent='已套用本地模板。选择生成草稿即可试用，无需再次调用模型。';
            } else if (r.kind==='tools') {
                platform.value='tools';platform.onchange();
                notice.textContent='已选效率工具，点击 AI 设计界面继续。';
            } else run(()=>startProgram(r.kind,goal));
        };
        status.textContent='';
    },true);
    el('plan').onclick=()=>run(async()=>{
        const goal=el('goal').value.trim();
        const r=await call('draft-plan',{kind:platform.value,goal,route:model.value});
        if (r.canceled) {status.textContent='已取消，布局未变。';return;}
        undo={...layout(),behavior:behavior.value,goal:el('goal').value};
        el('revert-plan').hidden=false;
        loadDesign(r.design);draw();
        suggestion={signature:JSON.stringify(layout()),goal,cases:r.design.cases};
        status.textContent='布局已生成。检查组件后点“生成草稿”，再由 AI 编写逻辑。';
    },true);
    el('revert-plan').onclick=()=>{
        if (!undo) return;
        loadDesign(undo);draw();undo=suggestion=null;el('revert-plan').hidden=true;
        notice.textContent='已恢复上一个布局。';
    };
    el('reset-layout').onclick=()=>{
        if (confirm('恢复初始布局和处理逻辑？')) {
            el('revert-plan').hidden=true;undo=suggestion=null;
            loadDesign({kind:'tools',name:'我的文本助手',rows:['input','run','clear','output'].map(make),color:'blue',behavior:'upper'});draw();
        }
    };
    el('build').onclick=()=>{
        const design=layout(),goal=el('goal').value.trim();
        const samples=behavior.value==='ai'&&suggestion&&goal===suggestion.goal&&JSON.stringify(design)===suggestion.signature?suggestion.cases:'';
        run(()=>create({design,behavior:behavior.value,goal},samples),behavior.value==='ai');
    };
    return {show,stopPreview:live.stop,syncModel(){if (view==='projects'&&!el('hub').hidden) show('projects');}};
};
