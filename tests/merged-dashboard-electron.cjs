const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain, session, dialog } = require('electron');
process.on('uncaughtException', error => { console.error('DESK_FAIL', error); app.exit(1); });
const RealManager = require('../app/software_manager');
const { PluginCatalog } = require('../app/plugin-catalog');
const python = require('../app/python-manager');
const root = process.env.SJZ_DESK_TEST;
assert(root && /^sjz-工作台-[a-zA-Z0-9]{6}$/.test(path.relative(fs.realpathSync(require('os').tmpdir()), root)));
const profile = path.join(root, 'profile'), tools = path.join(root, 'software'), py = path.join(root,'python');
const project = path.resolve(__dirname, '..');
for (const dir of [profile, tools, py]) fs.mkdirSync(dir);
const filter = file => !['.runtime', 'node_modules'].includes(path.basename(file));
for (const id of ['image-optimizer','pdf-studio','csv-data','file-batch']) {
    const folder = 'sanrenjz-tools-' + id;
    fs.cpSync(path.join(project,'app/software',folder), path.join(tools,folder), { recursive: true, filter });
}
fs.cpSync(path.join(project,'app/plugin_runtime'), path.join(root,'plugin_runtime'), { recursive: true, filter });
// 隔离目录模拟开发态的宿主依赖，打包态另用真实 ASAR 验收。
for (const dep of ['pdf-lib', ...Object.keys(require('pdf-lib/package.json').dependencies)]) {
    fs.cpSync(path.join(project,'node_modules',dep), path.join(root,'node_modules',dep), { recursive:true, filter });
}
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    migrationPrompted: true, pythonMode: 'none', autoStart: false, enableRightClickPanel: false,
    superPanelActions: [{id:'translate', title:'翻译'}, {id:'json',title:'JSON 格式化'}]
}));
let manager;
class FixtureManager extends RealManager {
    constructor(w,o) { super(w,o); this.pluginDir = tools; this.catalog = new PluginCatalog(tools); manager = this; }
    createPluginWindow(dir, config) { return super.createPluginWindow(dir, config, { startHidden: true }); }
}
class FixturePython extends python.PythonManager {
    constructor(options) { super({ ...options, pluginDir: py }); }
    async run() { throw new Error('测试禁止运行业务'); }
}
require.cache[require.resolve('../app/software_manager')].exports = FixtureManager;
require.cache[require.resolve('../app/python-manager')].exports = { ...python, PythonManager: FixturePython };
process.env.SANRENJZ_USER_DATA = profile;
process.env.SANRENJZ_ACCEPTANCE = '1';
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.setLoginItemSettings = () => {};
dialog.showMessageBox = async () => ({ response: 0 });
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']}, (_,cb)=>cb({ cancel:true })));
const ready = new Promise(resolve => app.once('browser-window-created', (_,win)=>win.webContents.once('did-finish-load',()=>resolve(win))));
const delay = ms => new Promise(resolve=>setTimeout(resolve, ms));
async function until(fn, label) {
    const end = Date.now()+8000;
    while (Date.now()<end) { if (await fn()) return; await delay(35); }
    throw new Error(label);
}
async function fixture(page) {
    const win = new BrowserWindow({ show:false, width:620, height:420, webPreferences:{nodeIntegration:true,contextIsolation:false,backgroundThrottling:false} });
    await win.loadFile(path.join(project,page));
    return code => win.webContents.executeJavaScript(code);
}
app.on('web-contents-created', (_, wc) => wc.on('preload-error', (_event, _path, error) => console.error('PRELOAD', error)));
const assistant=require('../app/assistant');
const createOriginal=assistant.createAssistant;
assistant.createAssistant=options=>{
    const instance=createOriginal(options),original=instance.handle;
    instance.handle=async(op,r,progress,instruction)=>{
        if (op!=='chat'||!instruction) return original(op,r,progress,instruction);
        if (instruction.includes('可选项')) return {text:JSON.stringify({name:'测试组合',steps:[{index:0},{index:1}]})};
        if (instruction.includes('Rust 程序生成')) return {text:JSON.stringify({name:'测试程序',keywords:['Rust'],description:'样例',source:'fn main(){print!("new-version");}'})};
        const kind=instruction.includes('Tkinter')?'python':'tools';
        const source=kind==='tools'?'<main><input id="c"><button id="convert">换算</button><p id="result"></p></main><script>convert.onclick=()=>result.textContent=c.value*1.8+32</script>':'import tkinter as tk\ntk.Tk().mainloop()';
        return {text:JSON.stringify({name:'摄氏转华氏',keywords:['换算'],description:'换算温度',source})};
    };
    return instance;
};
require('../main');
(async () => {
    const main = await ready;
    main.webContents.setBackgroundThrottling(false);
    const run = code => main.webContents.executeJavaScript(code);
    await until(()=>run("document.querySelectorAll('#plugins-container .dashboard-star').length===4"), '插件收藏入口');
    await run("document.querySelector('.dashboard-star').click();document.querySelectorAll('#plugins-container .dashboard-star')[1].click();document.querySelector('[data-engine=dashboard]').click();true");
    await until(()=>run("document.querySelectorAll('.favorite article').length===2"), '工作台收藏');
    const first = await run("document.querySelector('.favorite article').dataset.key");
    await run("document.querySelector('[aria-label=设置分组]').click();document.querySelector('#dashboard-group').value='办公'; document.querySelector('#dashboard-editor form').requestSubmit();document.querySelector('#dashboard-default').click();true");
    assert(await run("document.querySelector('#dashboard-list').textContent.includes('收藏 · 办公')"));
    await run("(()=>{const [a,b]=document.querySelectorAll('.favorite article');const dataTransfer=new DataTransfer();b.dispatchEvent(new DragEvent('dragstart',{dataTransfer}));a.dispatchEvent(new DragEvent('drop',{dataTransfer}));})()");
    assert.notEqual(await run("document.querySelector('.favorite article').dataset.key"), first);
    assert.equal(await run("document.querySelectorAll('.favorite').length"),1);
    const search = await fixture('search-window.html');
    assert.equal(await search("Object.values(searchLibrary.read().items).filter(x=>x.favorite && x.group==='办公').length"),2);
    await search("searchLibrary.record(" + JSON.stringify(first) + ");true");
    await until(()=>run("document.querySelector('.recent article')?.dataset.key==="+JSON.stringify(first)), '跨窗最近使用');
    const reloaded = new Promise(resolve=>main.webContents.once('did-finish-load',resolve));
    main.reload();
    await reloaded;
    await until(()=>run("!document.querySelector('#dashboard').hidden && document.querySelectorAll('.favorite article').length===2"), '启动首页');
    const image = path.join(root, "示例 '图片.png"), pdf = path.join(root,'测试.pdf'), csv = path.join(root,'表格.csv');
    const doc = await require('pdf-lib').PDFDocument.create();
    doc.addPage();
    fs.writeFileSync(pdf, await doc.save());
    fs.copyFileSync(path.join(project,'build/icon.png'), image);
    fs.writeFileSync(csv, '姓名,年龄\n小明,20\n');
    const original = [image,pdf,csv].map(file=>[file, fs.readFileSync(file)]);
    ipcMain.removeHandler('get-clipboard-context');
    ipcMain.handle('get-clipboard-context',()=>({text:'{"test":true}'}));
    const panel = await fixture('super-panel.html');
    await until(()=>panel("document.querySelector('.panel-subtitle').textContent.includes('JSON') && actions[0]?.recommended && actions.some(a=>a.id==='translate')"), 'JSON 排序');
    const copied = [];
    require('electron').clipboard.writeText = text => copied.push(text);
    await panel("executeAction(actions.find(a=>a.command==='compact-json'))");
    await panel("initSuperPanel({text:'(2 + 3) * 4'})");
    assert(await panel("actions[0].title==='复制 20' && actions[0].recommended"));
    await panel("executeAction(actions[0])");
    assert.deepEqual(copied, ['{\"test\":true}', '20']);
    await panel("initSuperPanel({text:"+JSON.stringify(image+'\n'+pdf)+"})");
    assert(await panel("actions[0].type==='host-files' && actions[0].paths.length===2 && actions[0].scene==='文件'"));
    await panel("initSuperPanel({text:"+JSON.stringify(pdf)+"})");
    assert(await panel("actions[0].type==='host-files' && actions[0].scene==='PDF 文件'"));
    assert.equal(await panel("require('electron').ipcRenderer.invoke('host:files',["+JSON.stringify(pdf)+"]).then(x=>x.success)"), false);
    async function send(paths, action, name, probe, fail = false) {
        console.log('TEST', action);
        const files = JSON.stringify(paths.map(path=>({path})));
        assert.equal(await run("document.dispatchEvent(Object.assign(new Event('drop',{cancelable:true}),{dataTransfer:{types:['Files'],files:"+files+"}}))"),false);
        const selector = '#file-actions [data-action='+action+']';
        await until(()=>run("!!document.querySelector('"+selector+"')"), '操作缺失 '+action);
        await run("document.querySelector('"+selector+"').click();true");
        await until(()=>run("!document.querySelector('#file-actions').open || !document.querySelector('#file-actions p').textContent.startsWith('正在')"), '接收超时');
        const error = await run("document.querySelector('#file-actions').open ? document.querySelector('#file-actions p').textContent : ''");
        if (fail) { assert.match(error,/已有数据/); await run("document.querySelector('#file-actions').close()"); }
        else if (error) {
            const detail = await manager.pluginWindows.get(name)?.webContents.executeJavaScript("document.querySelector('#bar')?.textContent || document.querySelector('#toast')?.textContent");
            assert.fail(error + ' ' + detail);
        }
        const win = manager.pluginWindows.get(name);
        assert(!win.isVisible());
        assert(await win.webContents.executeJavaScript(probe),probe);
    }
    await send([image], 'image-resizer', '图片优化器', 'entries.length===1');
    await send([image], 'image-converter', '图片优化器', 'entries.length===1');
    await send([pdf], 'split', 'PDF 页面工作台', "files.length===1 && mode==='split'");
    await send([csv], 'csv-table', 'CSV 数据表', "state.ready && document.body.textContent.includes('小明')");
    await send([csv], 'csv-table', 'CSV 数据表', 'state.ready', true);
    await send([image,pdf,csv], 'batch-renamer', '文件批处理中心', "sourcePaths.length===3 && !plan && current==='batch-renamer'");
    await send([pdf], 'file-checksum', '文件批处理中心', "sourcePaths.length===3 && current==='file-checksum'");
    // 从受信任的超级面板实际进入同一文件选择器。测试时禁止查询桌面焦点。
    const processes = require('child_process');
    const originalExec = processes.exec;
    const windowReady = new Promise(resolve=>app.once('browser-window-created', (_,win)=>win.webContents.once('did-finish-load',()=>resolve(win))));
    try {
        processes.exec = () => { throw new Error('隔离测试拦截前台窗口查询'); };
        await run("require('electron').ipcRenderer.invoke('test-right-click-function')");
    } finally { processes.exec = originalExec; }
    const actualPanel = await windowReady;
    assert(!actualPanel.isVisible());
    const fromPanel = code=>actualPanel.webContents.executeJavaScript(code);
    await fromPanel("initSuperPanel({text:"+JSON.stringify(pdf)+"})");
    await fromPanel("executeAction(actions[0])");
    assert(await fromPanel("!!document.querySelector('#file-actions [data-action=merge]')"));
    await fromPanel("document.querySelector('#file-actions [data-action=merge]').click();true");
    await until(()=>fromPanel("!document.querySelector('#file-actions').open"), '面板转交 PDF');
    assert(await manager.pluginWindows.get('PDF 页面工作台').webContents.executeJavaScript("mode==='merge' && files.length===1"));
    for (const [file, bytes] of original) assert.deepEqual(fs.readFileSync(file),bytes);
    await until(()=>run("document.querySelectorAll('.running article').length===4"), '运行状态');
    assert(!await run("localStorage.getItem(searchLibrary.storageKey).includes('示例')"));
    const catalog = await search("require('electron').ipcRenderer.invoke('search-catalog-get')");
    const command = catalog.contents.find(item=>item.title==='图片压缩');
    assert(command?.searchKey);
    await search("searchLibrary.save(s=>{searchLibrary.item(s,"+JSON.stringify(command.searchKey)+").favorite=true;});true");
    await until(()=>run("[...document.querySelectorAll('.favorite strong')].some(el=>el.textContent==='图片压缩')"),'工作台收藏内部命令');
    assert(!main.isVisible());
    assert.equal(await run("document.querySelectorAll('.recent article').length"), 4);
    // 安装与聊天在专门的 CLI 回环测试覆盖。此处仅替换模型回执，验证生成、确认和导出链路。
    const image2=path.join(root,'第二张.png');
    fs.copyFileSync(image,image2);
    let previewSender;
    const studioRequest = ipcMain._invokeHandlers.get('studio:request');
    ipcMain.removeHandler('studio:request');
    ipcMain.handle('studio:request', (event,op,data)=>{
        if (event.sender===previewSender && ['status','preview','draft-list','draft-read','draft-history','draft-env-status'].includes(op)) {
            return run("require('electron').ipcRenderer.invoke('studio:request',"+JSON.stringify(op)+","+JSON.stringify(data)+")");
        }
        if (op==='status' && !process.env.SJZ_DESK_PREVIEW) return {version:'test',source:'隔离',models:[]};
        if (op==='chat') return {text:JSON.stringify({width:1200,format:'webp',quality:85,prefix:'图-',number:true})};
        return studioRequest(event,op,data);
    });
    assert(await panel("require('electron').ipcRenderer.invoke('studio:request','run',{}).then(x=>!!x.error)"));
    await run("document.querySelector('[data-engine=studio]').click();true");
    await until(()=>run("!document.getElementById('studio-send').disabled"), '聊天入口');
    await run("document.querySelector('#studio [data-plan]').click();document.getElementById('studio-send').click();true");
    await until(()=>run("!!document.querySelector('#studio-history button')"), '工作流草稿');
    await run("document.querySelector('#studio-history button').click();true");
    assert.equal(await run("document.getElementById('studio-prefix').value"),'图-');
    await run("document.getElementById('studio-template').value='测试模板';document.getElementById('studio-save').click();true");
    assert(!await run("localStorage.getItem('sanrenjz.studio.v1').includes('示例')"));
    await run("fileDrop.present("+JSON.stringify([image,image2])+")");
    await run("document.querySelector('[data-action=image-workflow]').click();true");
    await until(()=>run("!document.getElementById('studio-run').disabled"), '预览');
    assert(await run("document.getElementById('studio-preview').textContent.includes('图-002-')"));
    const outputs=()=>fs.readdirSync(root).filter(f=>f.startsWith('三人聚智-图片-'));
    assert.deepEqual(outputs(),[]);
    dialog.showOpenDialog=async()=>({canceled:true});
    await run("document.getElementById('studio-run').click();true");
    await until(()=>run("document.getElementById('studio-result').textContent.includes('已取消')"),'取消选择');
    assert.deepEqual(outputs(),[]);
    manager.pluginWindows.get('图片优化器').destroy();
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[root]});
    await run("document.getElementById('studio-run').click();true");
    await until(()=>run("!document.getElementById('studio-run').disabled"),'图片工作流');
    assert.match(await run("document.getElementById('studio-result').textContent"),/处理完成/);
    const dir=path.join(root,outputs()[0]);
    const names=fs.readdirSync(dir).sort();
    assert.equal(names.length,2);
    assert.match(names[0],/^图-001-.*\.webp$/);
    const bytes=fs.readFileSync(path.join(dir,names[0]));
    assert.equal(bytes.subarray(8,12).toString(),'WEBP');
    assert.equal(await run("createImageBitmap(new Blob([require('fs').readFileSync("+JSON.stringify(path.join(dir,names[0]))+")])).then(i=>i.width)"),1200);
    assert.deepEqual(fs.readFileSync(image),original[0][1]);
    await run("document.getElementById('studio-next').click();true");
    await until(()=>run("!!document.querySelector('#file-actions [data-action=file-checksum]')"),'输出副本二次处理');
    await run("document.getElementById('file-actions').close();true");
    const ui=(id,expr='click()')=>run("document.getElementById('studio-"+id+"')."+expr+";true");
    await ui('chat-tab');
    const sendMode=async kind=>{
        await ui('mode',"value='"+kind+"'");
        await ui('mode','onchange()');
        await ui('input',"value='换算'");
        await ui('send');
        await until(()=>run("!document.getElementById('studio-send').disabled"),'等待生成');
        assert.equal(await run("document.getElementById('studio-status').textContent"),'');
    };
    async function install() {
        assert(await run("!!document.querySelector('#studio-history article:last-child details')"));
        await run("document.querySelector('#studio-history article:last-child button').click();true");
        await until(()=>run("document.querySelector('#studio-history article:last-child').textContent.includes('已安装') || document.getElementById('studio-status').textContent"),'等待导入');
        assert.equal(await run("document.getElementById('studio-status').textContent"),'');
    }
    await sendMode('tools');
    assert(await run("!document.getElementById('studio-round').hidden"));
    await ui('input',"value='保留原功能，继续调整布局'");
    await ui('send');
    await until(()=>run("document.getElementById('studio-round').textContent.includes('第 2 稿')"),'连续开发第二稿');
    assert.equal(fs.readdirSync(tools).length,4);
    await install();
    await until(()=>run("document.getElementById('studio-mode').value==='edit' && document.getElementById('studio-target').value.startsWith('tools:studio-')"),'安装后继续修改当前插件');
    await run("document.querySelector('#studio-history article:last-child button').click();true");
    await until(()=>manager.pluginWindows.get('摄氏转华氏')?.webContents.mainFrame.frames.length,'工具子窗口');
    const frame=manager.pluginWindows.get('摄氏转华氏').webContents.mainFrame.frames[0];
    await until(()=>frame.executeJavaScript("!!document.getElementById('convert')"),'生成界面');
    assert.equal(await frame.executeJavaScript('typeof require'),'undefined');
    assert.match(await frame.executeJavaScript("document.getElementById('c').value=100;document.getElementById('convert').click();document.getElementById('result').textContent"),/212/);
    await sendMode('python');
    assert.equal(fs.readdirSync(py).length,0);
    await install();
    const generated=path.join(py,fs.readdirSync(py)[0]);
    for (const file of ['settings.json','main.py','config.json','VBS运行.vbs','standalone_launcher.py','plugin_config_runtime.py','logo.png','logo.ico']) assert(fs.existsSync(path.join(generated,file)),file);
    if (process.env.SJZ_RUST_TEST) {
        const rs=path.join(root,'测试.rs');
        fs.writeFileSync(rs,'fn main() { println!("rust-test-{}", 7 * 9); }');
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[rs]});
        await run("document.querySelector('[data-engine=rust]').click();true");
        await ui('rust');
        await until(()=>run("document.getElementById('rust-import').open"),'Rust 导入预览');
        await run("document.querySelector('#rust-import [value=save]').click();true");
        await until(()=>run("!!document.querySelector('.plugin-card[data-engine=rust]')"),'Rust 菜单');
        assert(!manager.pluginWindows.has('Rust 测试'));
        await run("document.getElementById('rust-environment').click();true");
        await until(()=>run("document.querySelector('#studio-management h3')?.textContent.includes('rustc')"),'检测 Rust 工具链');
        await run("document.querySelector('#studio-management header button').click();true");
        await delay(100);
        await run("document.querySelector('.plugin-card[data-engine=rust] .studio-deps').click();true");
        await until(()=>run("!!document.querySelector('#studio-management textarea')"),'Rust 独立依赖');
        await run("document.querySelector('#studio-management textarea').value='--bad';document.querySelector('#studio-management footer button').click();true");
        await until(()=>run("document.querySelector('#studio-management [role=status]').textContent.includes('格式错误')"),'拒绝异常依赖');
        await run("document.querySelector('#studio-management header button').click();true");
        if (process.env.SJZ_CARGO_LIVE==='1') {
            // 显式联网回归，仅在临时目录下载指定的测试依赖。
            dialog.showMessageBox=async()=>({response:1});
            await delay(100);
            await run("document.querySelector('.plugin-card[data-engine=rust] .studio-deps').click();true");
            await until(()=>run("!!document.querySelector('#studio-management textarea')"),'打开依赖清单');
            await run("document.querySelector('#studio-management textarea').value='itoa=1.0.15';document.querySelector('#studio-management footer button').click();true");
            for (let n=0;n<100&&await run("document.querySelector('#studio-management header button').disabled");n++) await delay(300);
            assert.match(await run("document.querySelector('#studio-management [role=status]').textContent"),/已更新/);
            const program=path.join(tools,fs.readdirSync(tools).find(n=>n.startsWith('studio-')&&fs.existsSync(path.join(tools,n,'main.rs'))),'main.rs');
            fs.writeFileSync(program,'fn main(){ println!("rust-test-{}", itoa::Buffer::new().format(63)); }');
            await run("document.querySelector('#studio-management header button').click();true");
        }
        await run("document.querySelector('.plugin-card[data-engine=rust]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true");
        await until(()=>manager.pluginWindows.has('Rust 测试'),'Rust 窗口');
        const rust=manager.pluginWindows.get('Rust 测试').webContents;
        await until(()=>rust.executeJavaScript("document.getElementById('output')?.textContent.includes('rust-test-63')"),'双击直接运行');
        await run("document.querySelector('.plugin-card[data-engine=rust] .studio-edit').click();true");
        await until(()=>run("document.getElementById('studio-existing-source').textContent.includes('rust-test')"),'Rust 源码');
        await ui('test');
        await until(()=>run("document.getElementById('studio-diagnostic').textContent.includes('编译和链接通过')"),'Rust 检查');
        manager.pluginWindows.get('Rust 测试').destroy();
        await until(()=>!manager.pluginWindows.has('Rust 测试'),'关闭测试窗口');
        dialog.showMessageBox=async()=>({response:1});
        await ui('sample-run');
        await until(()=>run("document.getElementById('studio-sample-result').textContent.includes('rust-test-63')"),'试运行回执');
        await ui('input',"value='改为输出 new-version'");
        await ui('send');
        await until(()=>run("!!document.querySelector('#studio-history article:last-child button')"),'编辑草稿');
        await run("document.querySelector('#studio-history article:last-child button').click();true");
        await until(()=>run("!document.getElementById('studio-undo').disabled && document.getElementById('studio-existing-source').textContent.includes('new-version')"),'应用修改');
        await ui('versions');
        await until(()=>run("document.querySelectorAll('#studio-management mark').length===2"),'历史对比');
        assert(await run("document.querySelector('#studio-management mark').textContent.includes('rust-test')"));
        await run("document.querySelector('#studio-management footer button').click();true");
        await until(()=>run("!document.getElementById('studio-management').open && document.getElementById('studio-existing-source').textContent.includes('rust-test')"),'恢复所选版本');
        await ui('undo');
        await until(()=>run("document.getElementById('studio-existing-source').textContent.includes('new-version') && !document.getElementById('studio-undo').disabled"),'恢复后可撤销');
        await ui('undo');
        await until(()=>run("document.getElementById('studio-existing-source').textContent.includes('rust-test') && !document.getElementById('studio-send').disabled"),'恢复旧版');
        await ui('chat-tab');
    }
    await sendMode('plan');
    await run("document.querySelector('#studio-history article:last-child button').click();true");
    await until(()=>run("document.querySelectorAll('#studio-chain article').length===2"),'AI 编排');
    await ui('text',"value=' abc \\nabc'");
    dialog.showMessageBox=async()=>({response:1});
    await ui('execute');
    await until(()=>run("document.getElementById('studio-cancel').hidden"),'等待执行完成');
    assert.match(await run("document.getElementById('studio-log').textContent"),/abc/);
    await until(()=>run("document.getElementById('studio-log').textContent.endsWith('abc\\n')"),'运行组合');
    assert.equal(await run("document.getElementById('studio-log').textContent.match(/abc/g).length"),1);
    await ui('store');
    await until(()=>run("!!localStorage.getItem('sanrenjz.studio.flows.v1')"),'保存组合');
    await ui('market-tab');
    assert(await run("document.getElementById('studio-gallery').textContent.includes('测试组合')"));
    assert(!main.isVisible());
    if (process.env.SJZ_DESK_PREVIEW) {
        const preview = new BrowserWindow({show:false,width:1040,height:800,webPreferences:{offscreen:true,nodeIntegration:true,contextIsolation:false}});
        previewSender = preview.webContents;
        await preview.loadFile(path.join(project,'index.html'));
        await delay(700);
        await preview.webContents.executeJavaScript("document.querySelector('[data-engine=studio]').click();true");
        await until(()=>previewSender.executeJavaScript("!document.getElementById('studio-send').disabled"),'预览引擎');
        await delay(250);
        fs.writeFileSync(path.join(project,'dist/studio-chat.png'),(await preview.webContents.capturePage()).toPNG());
        if (process.env.SJZ_RUST_TEST) {
            await previewSender.executeJavaScript("document.querySelector('[data-engine=rust]').click();true");
            await delay(300);
            fs.writeFileSync(path.join(project,'dist/studio-rust.png'),(await preview.webContents.capturePage()).toPNG());
            await previewSender.executeJavaScript("document.querySelector('.plugin-card[data-engine=rust] .studio-edit').click();true");
            await delay(500);
            fs.writeFileSync(path.join(project,'dist/studio-edit.png'),(await preview.webContents.capturePage()).toPNG());
            await previewSender.executeJavaScript("document.getElementById('studio-versions').click();true");
            await until(()=>previewSender.executeJavaScript("!!document.querySelector('#studio-management mark')"),'历史预览');
            await delay(240);
            fs.writeFileSync(path.join(project,'dist/studio-versions.png'),(await preview.webContents.capturePage()).toPNG());
            await previewSender.executeJavaScript("document.getElementById('studio-management').close();true");
        }
        preview.webContents.send('studio:files',[image,image2]);
        await delay(400);
        assert(await previewSender.executeJavaScript("document.getElementById('studio').getBoundingClientRect().right<=document.documentElement.clientWidth"));
        fs.writeFileSync(path.join(project,'dist/studio-workflow.png'),(await preview.webContents.capturePage()).toPNG());
        await preview.webContents.executeJavaScript("document.querySelector('[data-engine=dashboard]').click();true");
        await delay(350);
        fs.writeFileSync(path.join(project,'dist/dashboard-review.png'),(await preview.webContents.capturePage()).toPNG());
    }
    console.log('DESK_OK');
    app.isQuiting = true;
    app.exit(0);
})().catch(error=>{ console.error('DESK_FAIL',error); app.exit(1); });
