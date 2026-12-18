'use strict';
const fs=require('fs');
const path=require('path');

// 这些纯函数也会随插件写入离线页面，不依赖安装目录或系统上的 Excel。
function tableCore() {
    function check(rows) {
        if (!Array.isArray(rows)||!rows.length||rows.length>20001||!Array.isArray(rows[0])||
            !rows[0].length||rows[0].length>256||rows.length*rows[0].length>200000) throw Error('表格限 2 万行数据、256 列和 20 万个单元格。');
        const width=rows[0].length;
        let size=0;
        for (const row of rows) {
            if (!Array.isArray(row)||row.length!==width) throw Error('数据列数与表头不一致。');
            for (const v of row) {
                if (typeof v!=='string'||v.length>32767||(size+=v.length)>8000000) throw Error('请缩小数据范围或检查超长单元格。');
            }
        }
        return rows;
    }
    function parse(text,sep=',') {
        const rows=[];
        let row=[],s='',quoted=false,closed=false,count=0;
        text=text.replace(/^\uFEFF/,'');
        // 引号内的换行是单元格内容，双引号用两个连续引号表示。
        for (let i=0;i<=text.length;i++) {
            const c=text[i];
            if (quoted) {
                if (c===undefined) throw Error('存在未闭合的双引号。');
                if (c==='"'&&text[i+1]==='"') {s+='"';i++;}
                else if (c==='"') {quoted=false;closed=true;}
                else s+=c;
            } else if (c===sep||c==='\r'||c==='\n'||c===undefined) {
                if (++count>200000||row.length>=256) throw Error('列数或数据量超限。');
                row.push(s);s='';closed=false;
                if (c!==sep) {
                    if (row.length!==1||row[0]!=='') rows.push(row);
                    if (c==='\r'&&text[i+1]==='\n') i++;
                    row=[];
                }
            } else if (closed||c==='"'&&s) throw Error('第 '+(rows.length+1)+' 条记录引号格式错误。');
            else if (c==='"') quoted=true;
            else s+=c;
        }
        return check(rows);
    }
    function csv(rows,safe=false) {
        return check(rows).map(row=>row.map(v=>{
            // 对外 CSV 不让表格软件把不可信文本解释成公式，纯数字的正负号保留。
            if (safe&&/^\s*[=+@-]/.test(v)&&!/^[-+]?\d+(\.\d+)?$/.test(v)) v="'"+v;
            return /[",\r\n]/.test(v)?'"'+v.replaceAll('"','""')+'"':v;
        }).join(',')).join('\r\n');
    }
    function merge(sources) {
        const rows=[];
        for (const {name,data} of sources) {
            try {
                check(data);
                const header=data[0].map(v=>v.trim()),map=new Map(header.map((v,i)=>[v,i]));
                if (map.size!==header.length||map.has('')) throw Error('表头重复或为空。');
                if (!rows.length) rows.push(header);
                if (header.length!==rows[0].length||rows[0].some(k=>!map.has(k))) throw Error('表头与首份数据不匹配。');
                const order=rows[0].map(k=>map.get(k));
                if (rows.length+data.length-1>20001||(rows.length+data.length-1)*order.length>200000) throw Error('合并数据量超限。');
                for (const row of data.slice(1)) rows.push(order.map(i=>row[i]));
            } catch(e) {throw Error(name+' · '+e.message);}
        }
        return check(rows);
    }
    function clean(rows,{trim=false,query='',field=-1,key=-2}={}) {
        const seen=new Set(),result=[rows[0]];
        const q=query.toLowerCase();
        for (let row of rows.slice(1)) {
            if (trim) row=row.map(v=>v.trim());
            if (!row.some(Boolean)||q&&!(field<0?row:[row[field]]).some(v=>v.toLowerCase().includes(q))) continue;
            // 未填写主键的记录各自保留，避免把不同客户的空编号合并掉。
            const id=key<0?JSON.stringify(row):row[key];
            if (key!==-2&&id) {
                if (seen.has(id)) continue;
                seen.add(id);
            }
            result.push(row);
        }
        return result;
    }
    function xlsx(rows,zip) {
        check(rows);
        const files={},ns='http://schemas.openxmlformats.org/',rel=ns+'officeDocument/2006/relationships',sheet=ns+'spreadsheetml/2006/main';
        function add(name,xml) {files[name]=new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>'+xml);}
        const links=(type,target)=>'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/'+type+'" Target="'+target+'"/></Relationships>';
        add('[Content_Types].xml','<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
        add('_rels/.rels',links('officeDocument','xl/workbook.xml'));
        add('xl/workbook.xml','<workbook xmlns="'+sheet+'" xmlns:r="'+rel+'"><sheets><sheet name="合并结果" sheetId="1" r:id="rId1"/></sheets></workbook>');
        add('xl/_rels/workbook.xml.rels',links('worksheet','worksheets/sheet1.xml'));
        const col=n=>n>26?col(Math.floor((n-1)/26))+col((n-1)%26+1):String.fromCharCode(64+n);
        const xml=v=>v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\r','&#13;');
        // 所有结果写成文本单元格，保留长编号和前导零，绝不生成公式或外部引用。
        const body=rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>'<c r="'+col(j+1)+(i+1)+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>').join('')+'</row>').join('');
        add('xl/worksheets/sheet1.xml','<worksheet xmlns="'+sheet+'"><sheetData>'+body+'</sheetData></worksheet>');
        return zip.zipSync(files,{level:3});
    }
    function inspect(buffer,fflate) {
        let size=0,n=0;
        const parts=fflate.unzipSync(new Uint8Array(buffer),{filter(info){
            if (++n>1000||(size+=info.originalSize)>24*1024*1024) throw Error('工作簿解压后超过 24 MB 或条目过多。');
            return /^xl\/worksheets\/[^/]+\.xml$/i.test(info.name);
        }});
        // 防止超大稀疏坐标让读取库创建远大于实际内容的二维数组。
        for (const part of Object.values(parts)) {
            let width=0,height=0;
            const xml=new TextDecoder().decode(part);
            for (const [,col,num] of xml.matchAll(/(?:\br=["']|\bref=["']|:)([A-Z]+)(\d+)(?=["':])/g)) {
                width=Math.max(width,[...col].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0));
                height=Math.max(height,Number(num));
                if (width>256||height>20001||height*width>200000) throw Error('工作表范围过大，请移除空白格式区域。');
            }
        }
    }
    return {parse,csv,merge,clean,xlsx,check,inspect};
}

function sheetPanel(core) {
    const $=id=>document.getElementById(id);
    const panel=$('sjz-sheets');
    if (!panel) return;
    const status=$('sheet-info'),input=$('input'),button=$('run');
    const pick=$('sheet-pick'),filter=$('sheet-field'),key=$('sheet-key');
    const send=rows=>window.parent.postMessage({type:'studio-table-result',rows},'*');
    let batch=[],revision=0,heading='';
    function clear() {
        send(null);
        $('table')?.replaceChildren();
        if ($('output')) $('output').value='';
        $('error').textContent='';
    }
    function columns(header) {
        const signature=JSON.stringify(header);
        if (signature===heading) return;
        heading=signature;
        filter.options.length=1;key.options.length=2;
        header.forEach((label,i)=>{
            filter.add(new Option(label,i));
            key.add(new Option('按 '+label+' 去重',i));
        });
    }
    async function load(files) {
        const turn=++revision;
        batch=[];clear();pick.replaceChildren();pick.hidden=true;
        input.value='';button.disabled=input.disabled=true;
        const list=Array.from(files).filter(f=>/\.(xlsx|csv|tsv)$/i.test(f.name)&&!f.name.startsWith('~$'));
        try {
            if (!list.length||list.length>30||list.reduce((n,f)=>n+f.size,0)>10485760) throw Error('请选择 1 至 30 份 XLSX、CSV 或 TSV，合计不超过 10 MB。');
            const next=[],names=new Set();
            for (const file of list) {
                const name=file.webkitRelativePath||file.name;
                try {
                    status.textContent='正在读取 '+name;
                    const bytes=await file.arrayBuffer();
                    if (turn!==revision) return;
                    if (/\.xlsx$/i.test(name)) {
                        core.inspect(bytes,fflate);
                        const sheets=(await readXlsxFile(bytes,{getSheets:true})).map(s=>s.name);
                        if (turn!==revision) return;
                        if (!sheets.length) throw Error('没有可读工作表。');
                        sheets.forEach(s=>names.add(s));next.push({name,bytes,sheets});
                    } else {
                        const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
                        next.push({name,data:core.parse(text,/\.tsv$/i.test(name)?'\t':',')});
                    }
                } catch(e) {throw Error(name+' · '+e.message);}
            }
            if (turn!==revision) return;
            batch=next;
            pick.add(new Option('各工作簿的第一张表',''));
            for (const name of names) pick.add(new Option(name,name));
            pick.hidden=!names.size;
            await combine();
        } catch(e) {
            if (turn===revision) {status.textContent=e.message;input.disabled=button.disabled=false;}
        }
    }
    async function combine() {
        const turn=++revision,selected=pick.value,all=[];
        clear();button.disabled=input.disabled=true;input.value='';
        try {
            let count=0;
            for (const {name,bytes,sheets,data} of batch) {
                if (selected&&sheets&&!sheets.includes(selected)) throw Error(name+' · 缺少工作表“'+selected+'”。');
                try {
                    const values=data||(await readXlsxFile(bytes,{sheet:selected||1,trim:false,parseNumber:v=>v})).map(row=>
                        Array.from(row,v=>v instanceof Date?v.toISOString().replace(/T00:00:00.000Z$/,''):String(v??'')));
                    if (turn!==revision) return;
                    if ((count+=values.length*(values[0]?.length||0))>200000) throw Error('合计超过 20 万个单元格。');
                    all.push({name,data:values});
                } catch(e) {throw Error(name+' · '+e.message);}
            }
            const rows=core.merge(all);
            columns(rows[0]);input.value=core.csv(rows);
            status.textContent=all.length+' 份文件 · '+(rows.length-1)+' 行数据 · 核对后点击处理';
        } catch(e) {if (turn===revision) status.textContent=e.message;}
        finally {if (turn===revision) button.disabled=input.disabled=false;}
    }
    pick.onchange=combine;
    for (const id of ['sheet-files','folder']) if ($(id)) $(id).onchange=e=>{
        const files=Array.from(e.target.files);e.target.value='';
        if (files.length) load(files);
    };
    panel.oninput=()=>{
        clear();
        if (input.value) status.textContent='筛选条件已修改，请重新处理。';
    };
    input.addEventListener('input',()=>{clear();status.textContent='使用编辑后的 CSV 内容';});
    button.addEventListener('click',clear,true);
    if ($('clear')) $('clear').addEventListener('click',()=>{
        revision++;batch=[];pick.replaceChildren();pick.hidden=true;
        filter.options.length=1;key.options.length=2;key.value='-2';heading='';
        $('sheet-trim').checked=false;$('sheet-query').value='';
        input.disabled=button.disabled=false;status.textContent='';clear();
    });
    window.sjzGrid=text=>{
        clear();
        if (!text) {status.textContent='';return;}
        const raw=core.merge([{name:'处理结果',data:core.parse(text)}]);
        columns(raw[0]);
        const rows=core.clean(raw,{trim:$('sheet-trim').checked,field:Number(filter.value),query:$('sheet-query').value,key:Number(key.value)});
        if ($('output')) $('output').value=core.csv(rows);
        else for (const row of rows.slice(0,101)) {
            const tr=$('table').insertRow();
            for (const v of row) tr.insertCell().textContent=v;
        }
        status.textContent='结果 '+(rows.length-1)+' 行 · '+rows[0].length+' 列'+(rows.length>101&&$('table')?' · 预览前 100 行，导出全部':'');
        send(rows);
    };
}
function downloadBar(core,zip) {
    const child=document.querySelector('iframe'),bar=document.getElementById('sheet-save');
    let rows;
    // 子页面只有提供文本矩阵的能力。格式、文件名和保存动作全部由本地外壳确定。
    window.addEventListener('message',event=>{
        if (event.source!==child.contentWindow||event.data?.type!=='studio-table-result') return;
        rows=null;
        try {if (event.data.rows) rows=core.check(event.data.rows);} catch {}
        for (const button of bar.querySelectorAll('button')) button.disabled=!rows;
        bar.querySelector('span').textContent=rows?'导出 '+(rows.length-1)+' 行':'处理后可导出';
    });
    bar.onclick=e=>{
        if (!e.isTrusted||!rows||e.target.tagName!=='BUTTON') return;
        const excel=e.target.id==='save-xlsx';
        const blob=new Blob([excel?core.xlsx(rows,zip):'\ufeff'+core.csv(rows,true)],{type:excel?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv;charset=utf-8'});
        const a=document.createElement('a');
        a.href=URL.createObjectURL(blob);
        a.download='合并结果.'+(excel?'xlsx':'csv');
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    };
}
function styles() {
    return 'main{margin:12px auto;padding:18px}h2{font-size:21px}#sjz-sheets{border:1px solid #dce3f4;border-radius:12px;padding:12px 16px;margin:14px 0 8px;min-width:0}legend{font-weight:600}'+
        '.pick{display:inline-flex;position:relative;margin:0 8px 0 0;background:#edf3ff;color:#2b529c;cursor:pointer;border-radius:8px;padding:8px 12px}.pick:focus-within{outline:2px solid #4159ce}'+
        '.pick input[type=file]{inset:0;opacity:0;position:absolute;margin:0;cursor:pointer;height:100%}#sjz-sheets select,#sheet-query{min-width:0;font-size:14px}'+
        'details{margin-top:10px;color:#53698b;font-size:14px}summary{cursor:pointer}#sheet-info{font-weight:600;color:#087f76}#sheet-info:not(:empty){margin-top:6px}small{color:#53698b}td{white-space:pre-wrap;overflow-wrap:anywhere;padding:8px}tr:first-child{font-weight:600}';
}
function markup(title,folder) {
    return '<fieldset id="sjz-sheets"><legend>'+title+'</legend>'+
        '<label class="pick">选择多个文件<input id="sheet-files" type="file" multiple accept=".xlsx,.csv,.tsv"></label>'+
        (folder?'<label class="pick">'+folder+'<input id="folder" type="file" webkitdirectory multiple></label>':'')+
        '<select id="sheet-pick" aria-label="工作表" hidden></select>'+
        '<div style="display:flex;gap:8px"><select id="sheet-field" aria-label="筛选列"><option value="-1">搜索全部列</option></select>'+
        '<input id="sheet-query" placeholder="筛选关键词" aria-label="筛选关键词"><select id="sheet-key" aria-label="去重方式"><option value="-2">不去重</option><option value="-1">整行去重</option></select></div>'+
        '<label><input type="checkbox" id="sheet-trim"> 去除单元格首尾空白</label>'+
        '<small>最多 30 份，共 10 MB。首行为表头，CSV / TSV 用 UTF-8。只处理数据值，导出为文本，不保留公式与样式。</small><div role="status" id="sheet-info"></div></fieldset>';
}
function resources() {
    const read=(dir,file)=>fs.readFileSync(path.join(dir,file),'utf8');
    const f=path.resolve(path.dirname(require.resolve('fflate')),'..');
    const r=path.dirname(require.resolve('read-excel-file'));
    const script=(dir,file)=>'/*'+read(dir,'LICENSE')+'*/\n'+read(dir,file).replace(/\/\/# sourceMappingURL=.*$/gm,'')+'\n';
    const zip=script(f,'umd/index.js');
    return {
        inner:'<script>'+zip+script(r,'bundle/read-excel-file.min.js')+';('+sheetPanel+')('+tableCore+'());</script>',
        outer:'<style>#sheet-save{background:white;box-sizing:border-box;border-top:1px solid #dce3f4}#sheet-save button{border:none;background:#edf1fb;color:#25437c;font:inherit;padding:5px 14px;border-radius:6px;cursor:pointer}#sheet-save #save-xlsx{background:#087f76;color:white}#sheet-save button:disabled{opacity:.5;cursor:default}</style><div id="sheet-save" style="height:38px;display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:0 14px;font:14px system-ui;color:#34415c">'+
            '<span>处理后可导出</span><button disabled id="save-csv">导出 CSV</button><button disabled id="save-xlsx">导出 Excel</button></div>'+
            '<script>((module,exports,define)=>{'+zip+';('+downloadBar+')('+tableCore+'(),window.fflate);})();</script>'
    };
}
const enabled=source=>source.includes('id="sjz-sheets"');
module.exports={tableCore,markup,resources,enabled,styles};
