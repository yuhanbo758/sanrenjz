'use strict';
const fs=require('fs');
const path=require('path');
const os=require('os');
const {randomUUID}=require('crypto');

function validate(pictures,nativeImage) {
    if (!Array.isArray(pictures)||!pictures.length||pictures.length>4) throw Error('一次可发送 1 至 4 张图片。');
    let bytes=0;
    return pictures.map(data=>{
        if (!(data instanceof Uint8Array)||(bytes+=data.byteLength)>16*1024*1024) throw Error('图片总大小不能超过 16 MB。');
        const png=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
        if (png.length<33||png.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452') throw Error('无效的 PNG 图片。');
        const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
        if (!w||!h||w>16384||h>16384||w*h>16000000) throw Error('图片尺寸过大或无效。');
        if (nativeImage.createFromBuffer(png).isEmpty()) throw Error('图片解码失败。');
        return png;
    });
}

// 临时图可能已交给工作流或插件，退出时仅清理本次进程创建的文件。
function createPictures({dialog,nativeImage,window,temp=os.tmpdir()}) {
    const owned=new Set();
    let folder,bytes=0;
    async function handle(op,r) {
        const [png]=validate([r.png],nativeImage);
        if (op==='picture-paste') {
            if (bytes+png.length>256*1024*1024||owned.size>=256) throw Error('本次会话图片缓存已满，请重启应用后再试。');
            folder ||= fs.mkdtempSync(path.join(temp,'sjz-paste-'));
            const file=path.join(folder,'粘贴图片-'+randomUUID().slice(0,8)+'.png');
            await fs.promises.writeFile(file,png,{flag:'wx',mode:0o600});
            owned.add(file);bytes+=png.length;
            return {file};
        }
        if (op!=='picture-save') throw Error('不支持的图片操作。');
        const out=await dialog.showSaveDialog(window(),{title:'另存删行后的图片',defaultPath:'截图-已删行.png',filters:[{name:'PNG 图片',extensions:['png']}]});
        if (out.canceled||!out.filePath) return {canceled:true};
        const file=/\.png$/i.test(out.filePath)?out.filePath:out.filePath+'.png';
        try {await fs.promises.writeFile(file,png,{flag:'wx'});}
        catch(e) {if (e.code==='EEXIST') throw Error('文件已存在，请换一个新名称。');throw e;}
        return {file};
    }
    function close() {
        for (const file of owned) {try {fs.unlinkSync(file);} catch {}}
        if (folder) {try {fs.rmdirSync(folder);} catch {}}
        owned.clear();folder=null;bytes=0;
    }
    return {handle,close};
}

async function withImages(images,run) {
    if (!images?.length) return run([]);
    const dir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'sjz-vision-'));
    const files=[];
    try {
        for (const png of images) {
            const file=path.join(dir,files.length+'.png');
            files.push(file);
            await fs.promises.writeFile(file,png,{mode:0o600,flag:'wx'});
        }
        return await run(files);
    } finally {
        for (const file of files) await fs.promises.unlink(file).catch(()=>{});
        await fs.promises.rmdir(dir).catch(()=>{});
    }
}
module.exports={validate,createPictures,withImages};
