'use strict';
const path=require('path');
const fs=require('fs');
const {randomUUID,createHash}=require('crypto');
const {tableCore}=require('./studio-tables');

function kindOf(text) {
    if (/^[\s]*[{[]/.test(text)) {try {JSON.parse(text);return 'JSON';} catch {}}
    if (/^https?:\/\/\S+$/i.test(text.trim())) return '网址';
    if (text.includes('\t')&&text.includes('\n')) return '表格';
    if (/^\s*(?:def |class |function |const |let |import |fn |#include |<\w+.*>)/m.test(text)) return '代码';
    return '文本';
}
function transform(id,text) {
    if (id==='tsv-csv') {
        const core=tableCore();
        return core.csv(core.parse(text,'\t'),true);
    }
    if (id==='json-pretty') {
        // 只缩进原始标记，避免 JSON.parse 后再序列化改变长整数或重复字段。
        try {JSON.parse(text);} catch {throw Error('JSON 格式不正确。');}
        let depth=0,out='',prev='';
        const nl=()=>'\n'+'  '.repeat(depth);
        for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[^\s]/g)) {
            if (token==='}'||token===']') {
                depth--;
                if (prev!=='['&&prev!=='{') out+=nl();
            } else if (prev==='['||prev==='{'||prev===',') out+=nl();
            out+=token===':'?': ':token;
            if (token==='['||token==='{') depth++;
            if (out.length>20000) throw Error('缩进后的 JSON 超过 2 万字。');
            prev=token;
        }
        return out;
    }
    const urls=[...new Set((text.match(/https?:\/\/[^\s<>"'，。；）]+/gi)||[]))];
    if (!urls.length) throw Error('没有找到网址。');
    return urls.join('\n');
}

function createClips(clipboard,pick) {
    let entries=[],last='';
    function list() {
        return {items:entries.map(({id,kind,summary,thumb})=>({id,kind,summary,thumb}))};
    }
    function capture(mode) {
        const formats=clipboard.availableFormats();
        if (formats.some(f=>/concealed|transient|password|ExcludeClipboardContentFromMonitorProcessing|CanIncludeInClipboardHistory/i.test(f)))
            throw Error('已跳过标记为隐私的剪贴板内容。');
        const text=clipboard.readText();
        let data,summary,thumb,kind;
        if (text) {
            if (text.length>20000) throw Error('文字超过 2 万字。');
            if (/^\s*\d{4,8}\s*$|(?:password|api[-_ ]?key|bearer|验证码|密码|密钥|token)\s*[:=： ]|-----BEGIN [A-Z ]*PRIVATE KEY|sk-[\w-]{20,}/i.test(text))
                throw Error('可能含有密码或验证码，请手动粘贴所需片段。');
            kind=kindOf(text);summary=text.replace(/\s+/g,' ').slice(0,80);data=Buffer.from(text);
        } else {
            const image=clipboard.readImage();
            if (image.isEmpty()) throw Error('剪贴板没有文字或图片。');
            const {width,height}=image.getSize();
            if (width*height>12000000) throw Error('图片超过 1200 万像素。');
            data=image.toPNG();
            if (data.length>8*1024*1024) throw Error('图片超过 8 MB。');
            thumb=image.resize(width>height?{width:64}:{height:64}).toDataURL();
            kind='图片';summary=width+' × '+height;
        }
        const hash=createHash('sha256').update(kind).update(data).digest('hex');
        const same=hash===last;last=hash;
        if (mode==='prime'||(mode==='poll'&&same)) return {unchanged:true};
        entries=entries.filter(e=>e.hash!==hash);
        entries.unshift({id:randomUUID(),hash,summary,kind,thumb,data});
        let size=0;
        entries=entries.slice(0,20).filter(e=>(size+=e.data.length)<=16*1024*1024);
        return list();
    }
    function clear(){entries=[];last='';}
    async function handle(op,{id,mode}) {
        if (op==='flow-clip-list') return list();
        if (op==='flow-clip-clear') {clear();return list();}
        if (op==='flow-clip-capture') return capture(mode);
        const entry=entries.find(e=>e.id===id);
        if (!entry) throw Error('条目已被移除。');
        if (op==='flow-clip-delete') {entries=entries.filter(e=>e!==entry);return list();}
        if (op!=='flow-clip-use') throw Error('未知剪贴板操作。');
        if (entry.kind!=='图片') return {text:entry.data.toString(),kind:entry.kind};
        const parent=await pick('将剪贴板图片另存到新文件夹后处理',['openDirectory','createDirectory']);
        if (!parent) return {canceled:true};
        const folder=await fs.promises.mkdtemp(path.join(parent,'三人聚智-剪贴板-'));
        const file=path.join(folder,'剪贴板.png');
        await fs.promises.writeFile(file,entry.data,{flag:'wx'});
        return {paths:[file],kind:entry.kind};
    }
    return {handle,clear};
}
module.exports={kindOf,transform,createClips};
