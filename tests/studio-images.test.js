'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {validate,createPictures,withImages}=require('../app/studio-images');
const png=fs.readFileSync(path.resolve(__dirname,'../build/icon.png'));
const nativeImage={createFromBuffer:()=>({isEmpty:()=>false})};

test('图片只接受有限的 PNG，拒绝路径、伪造尺寸和解码失败',()=>{
    assert.equal(validate([png,png],nativeImage).length,2);
    for (const item of [[],[__filename],Array(5).fill(png),[Buffer.alloc(100)],[Buffer.alloc(16777217)]])
        assert.throws(()=>validate(item,nativeImage));
    const invalid=Buffer.from(png);
    invalid.writeUInt32BE(20000,16);
    assert.throws(()=>validate([invalid],nativeImage),/尺寸/);
    assert.throws(()=>validate([png],{createFromBuffer:()=>({isEmpty:()=>true})}),/解码/);
});

test('临时截图按会话清理，取消另存不写文件，已有文件不覆盖',async t=>{
    const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sjz-test-images-'));
    t.after(()=>fs.rmdirSync(temp));
    let out={canceled:true};
    const store=createPictures({dialog:{showSaveDialog:async()=>out},nativeImage,window:()=>null,temp});
    const {file}=await store.handle('picture-paste',{png});
    const before=fs.readFileSync(file);
    assert.equal((await store.handle('picture-save',{png})).canceled,true);
    out={filePath:file};
    await assert.rejects(store.handle('picture-save',{png}),/已存在/);
    assert.deepEqual(fs.readFileSync(file),before);
    out={filePath:path.join(temp,'用户保留')};
    const result=await store.handle('picture-save',{png});
    store.close();
    assert(!fs.existsSync(file));
    assert.deepEqual(fs.readFileSync(result.file),before);
    fs.unlinkSync(result.file);
});

test('Codex 失败时移除所有本次请求的图片',async()=>{
    let sources;
    await assert.rejects(withImages([png,png],async files=>{
        sources=files;
        assert.equal(files.length,2);
        for (const file of files) assert.deepEqual(fs.readFileSync(file),png);
        throw Error('test cancel');
    }),/test cancel/);
    assert(!fs.existsSync(path.dirname(sources[0])));
});
