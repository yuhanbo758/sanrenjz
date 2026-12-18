const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { createAssistant, routes } = require('../app/assistant');
const { candidates, spec } = require('../app/assistant-cli');
const { planImages } = require('../app/image-workflow');

function config(baseUrl) {
    const models = ['openai','responses','anthropic'].map(api=>({id:'demo-'+api,api,capabilities:['text']}));
    return {providers:[{id:'shared',name:'演示供应商',baseUrl,models:[...models,{id:'image',capabilities:['vision']}]}]};
}

test('模型目录按协议和能力筛选，改变地址后旧选择不可复用',async()=>{
    const catalog = config('https://example.com/v1');
    const assistant = createAssistant({root:os.tmpdir(),getConfig:()=>catalog,getSecret:()=>assert.fail('不应读取密钥'),loginModels:()=>[],discover:async()=>({file:'fixture',version:'1'})});
    assert.equal(routes(catalog,'opencode').length,3);
    const {models}=await assistant.handle('status',{engine:'codex'});
    assert.equal(models.length,1);
    assert.equal(JSON.stringify(models).includes('example.com'),false);
    catalog.providers[0].baseUrl='https://other.example/v1';
    await assert.rejects(assistant.handle('chat',{engine:'codex',route:models[0].id}),/刷新/);
});

test('本机路径优先，专用安装隔离，拒绝任意包或相对可执行文件',()=>{
    for (const engine of ['opencode','codex']) {
        const info=spec(engine,os.tmpdir());
        assert.match(info.url,/^https:\/\/registry\.npmjs\.org\//);
        assert.equal(Buffer.from(info.sha512,'base64').length,64);
        const files=candidates(engine,os.tmpdir(),{PATH:'.'});
        assert(files.every(p=>path.isAbsolute(p)));
        assert.equal(files.at(-1),info.file);
    }
    assert.throws(()=>spec('other',os.tmpdir()));
});

test('工作流命名预览去重，拒绝越界字段、非图片和异常尺寸',()=>{
    const s={width:1200,format:'webp',quality:85,prefix:'海报-',number:true};
    const files=['a.png','a.jpg','b.bmp'];
    const names=planImages(s,files).map(r=>r.after);
    assert.equal(new Set(names).size,3);
    assert(names.every(n=>/^海报-00\d-.*\.webp$/.test(n)));
    for (const bad of [{width:0},{width:9000},{quality:101},{prefix:'../bad'},{format:'exe'}]) {
        assert.throws(()=>planImages({...s,...bad},files));
    }
    assert.throws(()=>planImages(s,['test.py']));
});

test('本机真实 CLI 使用回环模拟模型，不向外部模型发请求',{skip:process.env.SANRENJZ_CLI_PROBE!=='1',timeout:90000}, async t=>{
    const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'sjz-assistant-'));
    const requests=[];
    const server=http.createServer((q,r)=>{
        const chunks=[];
        q.on('data',c=>chunks.push(c));
        q.on('end',()=>{
            const payload=JSON.parse(Buffer.concat(chunks).toString());
            requests.push({url:q.url,model:payload.model,image:JSON.stringify(payload).includes('data:image/'),authorized:q.headers.authorization==='Bearer dummy'});
            r.writeHead(200,{'Content-Type':'text/event-stream'});
            if (q.url.endsWith('chat/completions')) {
                for (const delta of [{role:'assistant',content:'TEST_OK'},{}]) {
                    r.write('data: '+JSON.stringify({id:'chatcmpl-1',created:1,model:payload.model,object:'chat.completion.chunk',
                        choices:[{index:0,delta,finish_reason:delta.content?null:'stop'}]})+'\n\n');
                }
                return r.end('data: [DONE]\n\n');
            }
            const item={id:'msg_1234',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'TEST_OK',annotations:[]}]};
            const response={id:'resp_1234',object:'response',status:'completed',model:payload.model,output:[item],usage:{input_tokens:5,output_tokens:1,total_tokens:6}};
            for (const [type,data] of [['response.created',{response:{...response,status:'in_progress',output:[]}}],
                ['response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}}],
                ['response.output_text.delta',{output_index:0,content_index:0,delta:'TEST_OK',item_id:item.id}],
                ['response.output_item.done',{output_index:0,item}],['response.completed',{response}]]) {
                r.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
            }
            r.end();
        });
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const old=process.env.CODEX_HOME;
    process.env.CODEX_HOME=root;
    const catalog=config('http://127.0.0.1:'+server.address().port+'/v1');
    const assistant=createAssistant({root,getConfig:()=>catalog,getSecret:()=> 'dummy',native:{}});
    t.after(async()=>{
        assistant.stop();
        if (old===undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME=old;
        server.closeAllConnections();server.close();
        if (path.dirname(root)===fs.realpathSync(os.tmpdir()) && fs.realpathSync(root)===root) {
            await fs.promises.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:150});
        }
    });
    for (const engine of ['codex','opencode']) {
        const status=await assistant.handle('status',{engine});
        assert(status.version);
        const {text}=await assistant.handle('chat',{engine,route:status.models[0].id,messages:[{role:'user',content:'请回复 TEST_OK'}]});
        assert.equal(text,'TEST_OK');
        const messages=[{role:'user',content:'请看图片后回复 TEST_OK'}];
        const pictures=[fs.readFileSync(path.resolve(__dirname,'../build/icon.png'))];
        const visual=await assistant.handle('chat',{engine,route:status.models[0].id,messages,pictures});
        assert.equal(visual.text,'TEST_OK');
        assert.equal(typeof messages[0].content,'string');
        assert(requests.at(-1).image,engine+' 应将图片传给模型');
    }
    assert(requests.some(x=>x.model==='demo-responses' && x.url==='/v1/responses' && x.authorized));
    assert(requests.some(x=>x.model==='demo-openai' && x.url==='/v1/chat/completions' && x.authorized));
});

test('Codex 只显示当前 CLI 目录中公开的登录模型，缓存损坏时保留跟随默认选项',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sjz-models-'));
    const file=path.join(root,'models_cache.json');
    t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(root);});
    const {codexModels}=require('../app/assistant');
    fs.writeFileSync(file,JSON.stringify({models:[{slug:'demo',visibility:'list'},{slug:'secret',visibility:'hide'},
        {slug:'-bad',visibility:'list'},{slug:'demo',visibility:'list'}]}));
    const ai=createAssistant({root,getConfig:()=>null,native:{},discover:async()=>({version:'1',file:'fixture'}),loginModels:()=>codexModels(root)});
    const {models}=await ai.handle('status',{engine:'codex'});
    assert.deepEqual(models.map(m=>m.label),['Codex 登录 / demo']);
    fs.writeFileSync(file,'{');
    assert.deepEqual((await ai.handle('status',{engine:'codex'})).models,[]);
    await assert.rejects(ai.handle('chat',{engine:'codex',route:models[0].id}),/刷新/);
});
