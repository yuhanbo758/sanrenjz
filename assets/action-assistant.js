(() => {
    function add(parent,tag,text) {
        const child=document.createElement(tag);
        if (text!==undefined) child.textContent=text;
        parent.append(child);
        return child;
    }
    function option(parent,step,key,title,values) {
        const select=add(add(parent,'label',title),'select');
        for (const value of values) select.add(new Option(value.toUpperCase(),value));
        select.value=step[key];
        select.onchange=()=>step[key]=select.value;
    }
    window.createSheetFields=(parent,step)=>{
        const fields=add(parent,'div');
        fields.className='sheet-fields';
        for (const [key,title,hint] of [['sheet','工作表','默认首张'],['key','去重列','列名或 * 表示整行']]) {
            const input=add(add(fields,'label',title),'input');
            input.maxLength=128;input.placeholder=hint;input.value=step[key]||'';
            input.oninput=()=>step[key]=input.value;
        }
        option(fields,step,'format','另存为',['xlsx','csv']);
        const trim=add(add(fields,'label','去首尾空白'),'input');
        trim.type='checkbox';trim.checked=step.trim;trim.onchange=()=>step.trim=trim.checked;
        add(fields,'small','表头需一致，列顺序可不同。去重列留空不去重，重复值保留首行，空键分别保留。仅导出数据，不保留公式和样式。');
    };

    window.createActionDesk=({call,ipc,editor,engine,model,occupied,develop})=>{
        const box=add(document.body,'dialog');
        box.id='action-desk';box.setAttribute('aria-labelledby','desk-title');
        box.innerHTML='<header><strong id="desk-title">操作助手</strong><small id="desk-model"></small><button id="desk-close" aria-label="关闭">×</button></header>'+
            '<div class="desk-row"><input id="desk-goal" aria-label="操作需求" maxlength="1600" placeholder="想做什么？例如，去空行、去重再排序"><button id="desk-plan" class="primary">AI 处理 ↵</button></div>'+
            '<small id="desk-hint"></small>'+
            '<div class="desk-row"><button id="desk-pick">＋ 选择文件</button><span id="desk-files"></span><button id="desk-clear" hidden>移除文件</button></div>'+
            '<div id="desk-pictures" class="picture-strip"></div><textarea id="desk-text" rows="3" maxlength="20000" aria-label="正文" placeholder="在这里粘贴正文、截图，或拖入文件。也可以选下方的快捷方案。"></textarea>'+
            '<div id="desk-chips"></div><section id="desk-preview" hidden><strong id="desk-name"></strong><ol></ol><small id="desk-note"></small></section>'+
            '<p role="status" id="desk-status"></p><div id="desk-result" tabindex="0" hidden></div>'+
            '<footer><button id="desk-copy" hidden>复制结果</button><button id="desk-reveal" hidden>定位文件</button><button id="desk-edit">转到工作流编辑器</button><button id="desk-stop" hidden>停止</button><button id="desk-run" class="primary">确认并执行</button></footer>';
        const el=id=>box.querySelector('#desk-'+id);
        let paths=[],flow=null,rows=[],busy='',ticket=0;
        const status=message=>el('status').textContent=message;
        const images=window.studioImages;
        const reading=images.bind({target:box,call,get:()=>paths,set:files,status,locked:()=>!!busy||!box.open});
        function showResult(value,markdown) {
            const result=el('result');
            result.classList.toggle('ai-markdown',!!markdown);
            if (markdown) result.innerHTML=renderPluginMarkdown(value);
            else result.textContent=value;
            result.hidden=!value;
            if (value) {
                el('copy').hidden=false;
                el('copy').onclick=()=>{
                    const {clipboard}=require('electron');
                    if (markdown) clipboard.write({text:result.innerText,html:result.innerHTML});
                    else clipboard.writeText(value);
                    status('已复制文字结果。');
                };
                result.scrollIntoView({block:'nearest'});
            }
        }
        function rowEditor(auto) {
            if (paths.length!==1) return status('请一次选择一张截图进行删行。');
            const file=paths[0];
            images.editRow({file,goal:el('goal').value.trim(),route:occupied()?'':model.value,call,auto,
                done:saved=>{
                    status('已另存 · '+saved);
                    el('reveal').hidden=false;
                    el('reveal').onclick=()=>require('electron').shell.showItemInFolder(saved);
                }}).catch(e=>status(e.message));
        }
        function controls() {
            for (const field of box.querySelectorAll('input,textarea,select,button')) field.disabled=!!busy;
            el('edit').hidden=el('run').hidden=!flow&&!el('result').hidden;
            el('edit').disabled=el('run').disabled=!!busy||!flow;
            el('stop').hidden=!['flow-run','flow-assist','draft-create'].includes(busy);
            el('stop').disabled=false;
            el('model').textContent=engine.selectedOptions[0].textContent+' · '+(model.selectedOptions[0]?.textContent||'未选择模型');
        }
        function clearResult() {
            el('result').textContent='';el('result').hidden=el('reveal').hidden=el('copy').hidden=true;
            el('edit').hidden=el('run').hidden=false;
            el('copy').onclick=null;
            el('reveal').onclick=null;
        }
        async function task(op,message,fn) {
            if (busy) return;
            library.close();busy=op;controls();status(message);clearResult();
            try {await fn();}
            catch(e) {status(e.message+(op==='flow-run'?' 可在运行记录中查看进度。':op==='flow-assist'?' 如缺少合适的操作，可点“开发新工具”。':''));}
            finally {busy='';controls();}
        }
        function select(plan) {
            clearResult();status('');
            flow=plan?structuredClone(plan):null;
            el('preview').hidden=!flow;
            const list=box.querySelector('ol');list.replaceChildren();
            for (const chip of el('chips').children) chip.setAttribute('aria-pressed',String(chip.textContent===plan?.name));
            if (flow) {
                el('name').textContent=flow.name;
                for (const step of flow.steps) {
                    const li=add(list,'li',rows.find(row=>row.id===step.id)?.label||step.id);
                    if (step.id==='workbook') window.createSheetFields(li,step);
                    if (step.id==='image') {
                        const fields=add(li,'div');fields.className='sheet-fields';
                        const width=add(add(fields,'label','宽度 (px)'),'input');
                        width.type='number';width.value=step.width;width.min=1;width.max=8192;
                        width.oninput=()=>step.width=Number(width.value);
                        option(fields,step,'format','格式',['webp','jpg','png']);
                    }
                    if (step.id==='ai') {
                        const prompt=add(li,'textarea');prompt.maxLength=2000;prompt.value=step.prompt;
                        prompt.setAttribute('aria-label','AI 处理指令');prompt.oninput=()=>step.prompt=prompt.value;
                    }
                }
                const has=id=>flow.steps.some(s=>id.test(s.id));
                el('note').textContent=(has(/^ai$/)?'执行时会将当前文字发送给模型。':'')+
                    (has(/^(send:|process:|file:|tools:|python:)/)?'插件可能读取或修改原件，请只运行可信程序。':'')+
                    (has(/^(copy|workbook|image|save-text)$/)?'输出保存到新目录。':'');
            }
            controls();
        }
        async function files(next,preset) {
            if (busy) return;
            const id=++ticket;
            select(null);el('chips').replaceChildren();
            paths=[...new Set(next)];
            const visual=paths.length>0&&paths.length<=4&&paths.every(images.supported);
            images.strip(el('pictures'),paths,files);
            el('hint').textContent=visual?'AI 处理会发送需求和完整图片。点下方快捷方案可在本机处理。':'AI 处理会发送需求、可用操作和文件类型统计，处理文字时会发送正文。';
            el('text').hidden=!!paths.length;el('clear').hidden=!paths.length;
            el('files').textContent=paths.length?paths.length+' 个文件 · '+require('path').basename(paths[0]):'也可粘贴截图或拖入文件';
            el('files').title=paths.join('\n');
            try {
                const data=await call('flow-choices',{paths});
                // 用户可能连续拖入几批文件，旧请求不得覆盖最新方案。
                if (ticket!==id||!box.open) return;
                if (!flow) rows=data.rows;
                if (visual&&paths.length===1) add(el('chips'),'button','删除截图中的一行').onclick=()=>rowEditor(false);
                for (const plan of data.plans) add(el('chips'),'button',plan.name).onclick=()=>select(plan);
                if (!busy&&!flow&&preset) select(data.plans.find(p=>p.steps[0].id===preset));
                controls();
            } catch(e) {if (ticket===id&&!busy) status(e.message);}
        }
        function transfer(plan,inputs,body) {
            if (editor.hasDraft()&&!confirm('用当前方案替换编辑器中的内容？未保存的修改会丢失。')) return;
            document.querySelector('[data-engine=studio]').click();
            editor.load(plan,inputs,body);box.close();
        }
        const library=window.createActionLibrary({box,el,call,status,locked:()=>!!busy,
            develop(goal,kind) {
                if (!goal) {el('goal').focus();throw Error('请在需求框填写想开发的功能。');}
                if (!kind) {
                    if (develop(goal)) {box.close();document.getElementById('studio-goal').focus();}
                    return;
                }
                if (occupied()||!model.value) throw Error('请等待检测完成并选择可用模型。');
                if (!confirm('将需求发给当前模型生成插件草稿？会消耗模型额度。请先确认需求中不含敏感信息。')) return;
                return task('draft-create','正在生成插件草稿…',async()=>{
                    if (await develop(goal,kind)) box.close();
                    else status('未切换项目。');
                });
            },
            async load(data,retry) {
                if (retry) return transfer(data.flow,data.paths,data.text);
                const current=ticket;
                const available=await call('flow-choices',{paths});
                if (!box.open||current!==ticket||busy) return;
                if (data.flow.steps.every(step=>available.rows.some(r=>r.id===step.id))) {
                    rows=available.rows;library.close();el('goal').value='';select(data.flow);
                    status('已载入方案，使用当前输入。请先核对步骤和材料。');
                } else transfer(data.flow,[], '');
            },
            async material({paths:inputs=[],kind,text:body=''}) {
                el('text').value=body;el('goal').value='';
                const current=ticket+1;
                await files(inputs);
                if (current!==ticket||!box.open||busy) return;
                const step={'JSON':'json-pretty','表格':'tsv-csv','网址':'links','代码':'ai'}[kind];
                if (step&&rows.some(r=>r.id===step)) {
                    select({name:{'JSON':'整理 JSON','表格':'表格转 CSV','网址':'提取并去重网址','代码':'解释代码'}[kind],
                        steps:[step==='ai'?{id:step,prompt:'解释代码的功能与注意事项，不执行代码。'}:{id:step}]});
                } else if (!inputs.length) el('chips').firstChild?.click();
                status(inputs.length?'图片已另存，选择处理方式。':'已识别为'+kind+'，请核对正文和步骤。');
            }
        });
        function open({paths:next=[],goal='',preset,history=false}={}) {
            if (box.open) {el('goal').focus();return !next.length&&!goal;}
            if (busy||document.querySelector('dialog[open]:not(#file-actions)')) return false;
            el('goal').value=goal;el('text').value='';
            box.showModal();el('goal').focus();
            library.close();files(next,preset);
            if (history) library.history();
            Promise.resolve(window.studio.open()).then(controls);
            return true;
        }
        el('pick').onclick=async()=>{
            try {
                const data=await call('flow-files');
                if (box.open&&!data.canceled) files(data.paths);
            } catch(e) {status(e.message);}
        };
        el('clear').onclick=()=>files([]);
        el('goal').onkeydown=e=>{
            if (e.key!=='Enter'||e.isComposing||e.keyCode===229) return;
            e.preventDefault();if (!e.repeat) el('plan').click();
        };
        el('goal').oninput=()=>select(null);
        box.addEventListener('input',clearResult);
        el('plan').onclick=()=>{
            if (reading()) return status('正在读取图片，请稍候。');
            const visual=paths.length>0&&paths.length<=4&&paths.every(images.supported);
            const goal=el('goal').value.trim()||(visual?'请描述图片内容并提取图中文字。':'');
            if (visual&&images.wantsRow(goal)) return rowEditor(true);
            let runText=false;
            task('flow-assist','正在处理…',async()=>{
                if (occupied()) throw Error('请等待当前 AI 任务完成。');
                select(null);status('正在处理…');
                const data=await call('flow-assist',{goal,paths,route:model.value,hasText:!!text().trim(),pictures:visual?await images.encode(paths):undefined});
                if (data.answer) {showResult(data.answer,true);status('已完成');return;}
                rows=data.rows;select(data.flow);
                // 只自动处理纯文本，模型给出的其他步骤仍由用户检查后执行。
                const pure=flow.steps.every(s=>['ai','trim','unique','sort','json-pretty','tsv-csv','links'].includes(s.id));
                runText=!paths.length&&pure&&flow.steps.filter(s=>s.id==='ai').length<=1&&
                    (!!text().trim()||flow.steps.length===1&&flow.steps[0].id==='ai');
            }).then(()=>{if (runText&&box.open) el('run').click();});
        };
        const text=()=>paths.length?'':el('text').value;
        el('run').onclick=()=>task('flow-run','正在执行…',async()=>{
            if (occupied()&&flow.steps.some(s=>s.id==='ai')) throw Error('请等待当前 AI 任务完成。');
            const body=text()||(!paths.length&&flow.steps.length===1&&flow.steps[0].id==='ai'?el('goal').value:'');
            const data=await call('flow-run',{quick:true,flow,paths,text:body,route:model.value});
            if (data.canceled) return status('已取消执行。');
            status((data.log.at(-1)?.endsWith('（已交接）')?'已交接 · ':'完成 · ')+data.log.join(' → '));
            const output=data.files.filter(file=>!paths.includes(file));
            showResult(data.text,flow.steps.at(-1).id==='ai');
            if (output.length) {
                add(el('result'),'div',output.join('\n'));
                el('result').hidden=false;
                el('reveal').hidden=false;
                el('reveal').onclick=()=>require('electron').shell.showItemInFolder(output[0]);
            }
            (el('result').hidden?el('status'):el('result')).scrollIntoView({block:'nearest'});
        });
        ipc.on('studio:progress',(_,op,value)=>{if (busy==='flow-run'&&op===busy) status(value);});
        el('stop').onclick=async()=>{
            try {await call(busy==='flow-run'?'stop-workflow':'cancel');} catch(e) {status(e.message);}
        };
        el('edit').onclick=()=>{
            try {
                transfer(flow,paths,text());
            } catch(e) {status(e.message);}
        };
        el('close').onclick=()=>box.close();
        box.oncancel=e=>{if (busy) e.preventDefault();};
        box.onclose=()=>{
            if (box.open) return;
            library.close();++ticket;paths=[];el('goal').value=el('text').value=el('files').textContent=el('files').title='';
            el('pictures').replaceChildren();el('chips').replaceChildren();select(null);
        };
        return {open,files};
    };
})();
