'use strict';
const path=require('path');
const fs=require('fs');
const {fileOptions,checkFiles}=require('./file-actions');
const {tableCore}=require('./studio-tables');

const sheets=files=>files.length>0&&files.length<=30&&files.every(f=>/\.(xlsx|csv|tsv)$/i.test(f)&&!path.basename(f).startsWith('~$'));
function sheetOptions(s) {
    const {sheet='',key='',format='xlsx',trim=false}=s;
    if (![sheet,key].every(v=>typeof v==='string'&&v.length<=128&&!/[\x00-\x1f]/.test(v))||
        !['xlsx','csv'].includes(format)||typeof trim!=='boolean') throw Error('请检查工作表、去重列和导出格式。');
    return {id:'workbook',sheet:sheet.trim(),key:key.trim(),format,trim};
}
async function workbook(paths,options,parent,signal) {
    const files=await checkFiles(paths);
    if (!sheets(files)) throw Error('表格步骤只接受 1 至 30 个 XLSX、CSV 或 TSV 文件。');
    const {sheet,key,format,trim}=sheetOptions(options);
    const core=tableCore(),zip=require('fflate'),sources=[];
    let size=0,cells=0;
    for (const file of files) {
        signal.throwIfAborted();
        const name=path.basename(file);
        try {
            const stat=await fs.promises.lstat(file);
            if (!stat.isFile()||(size+=stat.size)>10485760) throw Error('文件不可用或表格总计超过 10 MB。');
            const bytes=await fs.promises.readFile(file,{signal});
            if (bytes.length!==stat.size) throw Error('文件发生变化，请重试。');
            let data;
            if (/\.xlsx$/i.test(file)) {
                core.inspect(bytes,zip);
                const values=await require('read-excel-file/node')(bytes,{sheet:sheet||1,trim:false,parseNumber:v=>v});
                data=values.map(row=>Array.from(row,v=>v instanceof Date?v.toISOString().replace(/T00:00:00.000Z$/,''):String(v??'')));
            } else data=core.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes),/\.tsv$/i.test(name)?'\t':',');
            if ((cells+=data.length*(data[0]?.length||0))>200000) throw Error('合计超过 20 万个单元格。');
            sources.push({name,data});
        } catch(e) {throw Error(name+' · '+e.message);}
    }
    signal.throwIfAborted();
    const rows=core.merge(sources);
    const index=key==='*'?-1:key?rows[0].indexOf(key):-2;
    if (key&&key!=='*'&&index<0) throw Error('未找到去重列“'+key+'”，请核对表头。');
    const result=core.clean(rows,{trim,key:index});
    const bytes=format==='csv'?'\ufeff'+core.csv(result,true):core.xlsx(result,zip);
    signal.throwIfAborted();
    const folder=await fs.promises.mkdtemp(path.join(parent,'三人聚智-合并-'));
    const dest=path.join(folder,'合并结果.'+format);
    await fs.promises.writeFile(dest,bytes,{flag:'wx'});
    return {file:dest,summary:files.length+' 份 · '+(rows.length-1)+' 行 → '+(result.length-1)+' 行'};
}

// 仅按整批扩展名和已安装目录给出候选，路径、文件名和正文都不进入规划请求。
function choices(rows,paths,host) {
    if (!paths.length) return rows.filter(r=>!['copy','image','workbook'].includes(r.id)&&! /^(file:|send:)/.test(r.id));
    const ids=new Set(['copy']);
    for (const option of fileOptions(paths)) ids.add('file:'+option.id);
    for (const item of host.python?.fileHandlers?.(paths)||[]) ids.add('send:'+item.id);
    if (sheets(paths)) ids.add('workbook');
    if (paths.every(p=>/\.(png|jpe?g|webp|bmp)$/i.test(p))) ids.add('image');
    return rows.filter(r=>ids.has(r.id)||r.id.startsWith('process:')&&r.acceptsFiles);
}
function suggestions(rows,paths) {
    const ids=new Set(rows.map(r=>r.id)),list=[];
    function add(name,...steps) {
        const flow={name,steps:steps.map(s=>typeof s==='string'?{id:s}:s)};
        if (flow.steps.every(s=>ids.has(s.id))) list.push(flow);
    }
    if (!paths.length) {
        add('去空行并去重','trim','unique');
        add('去重后排序','unique','sort');
        add('提炼要点',{id:'ai',prompt:'提炼以下内容的要点和待办，保留关键数字，不添加原文没有的信息。'});
        add('另存为 TXT','save-text');
    } else {
        add('合并表格',{id:'workbook'});
        add('整行去重并合并',{id:'workbook',key:'*',trim:true});
        add('缩至 1200 px · WebP',{id:'image',width:1200,format:'webp'});
        add(paths.length>1?'打开 PDF 合并预览':'打开 PDF 页面工作台','file:merge');
        add('拆分 PDF 预览','file:split');
        add('查看表格','file:csv-table');
        add('备份后预览改名','copy','file:batch-renamer');
        add('文件校验','file:file-checksum');
        add('另存副本','copy');
        for (const r of rows) if (r.id.startsWith('send:')) add(r.label.slice(0,48),r.id);
    }
    return list;
}
function describe(s,rows) {
    if (s.id==='workbook') return '合并表格 · '+(s.sheet||'首张工作表')+' · '+(s.key==='*'?'整行去重':s.key?'按“'+s.key+'”去重':'不去重')+(s.trim?' · 去首尾空白':'')+' · '+s.format.toUpperCase();
    if (s.id==='image') return '缩放并编号 · '+s.width+' px · '+s.format.toUpperCase();
    return rows.find(r=>r.id===s.id)?.label;
}
function checkSequence(flow,paths) {
    const steps=flow.steps;
    if (steps.length>8) throw Error('快捷方案最多 8 步，请简化需求。');
    for (let i=0;i<steps.length;i++) {
        const id=steps[i].id;
        if (i<steps.length-1&&/^(file:|send:|tools:|python:)/.test(id)) throw Error('打开窗口或交接文件只能放在最后一步。');
        if (paths.length&&i>0&&steps[i-1].id!=='copy'&&!(steps[i-1].id==='image'&&id==='file:file-checksum'))
            throw Error('文件类型可能已变化，请分次处理或在工作流编辑器中检查。');
    }
}
module.exports={sheets,sheetOptions,workbook,choices,suggestions,describe,checkSequence};
