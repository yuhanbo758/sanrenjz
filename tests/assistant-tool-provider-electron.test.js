'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawn } = require('child_process');

async function childMain() {
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const profile = process.env.SANRENJZ_ASSISTANT_TOOL_TEST_ROOT;
    if (!profile || !path.isAbsolute(profile)) throw new Error('缺少父进程分配的测试目录');
    app.setPath('userData', path.join(profile, 'user-data'));
    app.disableHardwareAcceleration();
    app.on('window-all-closed', () => {});
    const memory = new Map();
    const read = (name, key) => memory.get(`${name}:${key}`) ?? null;
    ipcMain.on('plugin-storage-get', (event, name, key) => { event.returnValue = read(name, key); });
    ipcMain.on('plugin-storage-set', (event, name, key, value) => { memory.set(`${name}:${key}`, value); event.returnValue = true; });
    ipcMain.handle('plugin-storage-get-async', (_event, name, key) => read(name, key));
    ipcMain.handle('plugin-storage-set-async', (_event, name, key, value) => { memory.set(`${name}:${key}`, value); return true; });
    ipcMain.handle('plugin-storage-remove-async', (_event, name, key) => { memory.delete(`${name}:${key}`); return true; });
    ipcMain.handle('get-plugin-data-directory', () => path.join(profile, 'plugin-data'));
    ipcMain.handle('ai-opencode-list-models', () => []);
    ipcMain.handle('register-plugin-features', () => true);
    ipcMain.handle('plugin-secret-get', () => ({ value: '', encryptionAvailable: true }));
    ipcMain.handle('plugin-secret-set', () => ({ success: true, encryptionAvailable: true }));
    ipcMain.handle('plugin-secret-remove', () => ({ success: true, encryptionAvailable: true }));
    await app.whenReady();
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
    const directory = path.join(__dirname, '..', 'app', 'software', 'sanrenjz.tools-ai');
    const win = new BrowserWindow({ show: false, width: 1000, height: 680, webPreferences: {
        nodeIntegration: true, contextIsolation: false, webSecurity: false,
        preload: path.join(directory, 'preload.js'), backgroundThrottling: false
    } });
    const errors = [];
    win.webContents.on('render-process-gone', (_event, details) => errors.push(`renderer: ${details.reason}`));
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    await win.loadFile(path.join(directory, 'index.html'));
    const result = await win.webContents.executeJavaScript(`(async () => {
        const stats = { executed: 0, confirmed: 0, delegated: 0 };
        window.services.showNotification = () => {};
        window.services.listInstalledPluginCapabilities = async () => [{ folder: 'fixture-tools', name: '测试工具', features: [{ code: 'query', explain: '查询', keywords: ['测试工具'] }] }];
        window.services.describeToolProvider = async () => ({ name: '测试工具', protocolVersion: 1 });
        window.services.delegateToPlugin = async () => { stats.delegated++; return { success: true }; };
        window.services.executeToolProvider = async () => {
            stats.executed++;
            return { text: '查到结果 <img src=x onerror="window.__injected=true">',
                items: [{ subject: '<script>window.__injected=true</script>', from: 'sender@example.test', preview: '正文' }],
                draft: { from: 'account@example.test', to: 'recipient@example.test', cc: 'copy@example.test', bcc: 'hidden@example.test', subject: '中文主题', text: '草稿正文', attachments: [{ filename: '附件.txt' }] },
                confirmation: { confirmationId: 'memory-only', expiresAt: new Date(Date.now() + 60000).toISOString() } };
        };
        window.services.confirmToolProvider = async () => { stats.confirmed++; return { text: '服务器已接受 · fixture' }; };
        document.getElementById('promptInput').value = '测试工具请查询';
        await sendMessage();
        const liveButton = document.querySelector('.tool-confirm-button');
        if (!document.querySelector('.tool-draft-preview')) throw new Error('未显示工具草稿：' + document.getElementById('chatContainer').textContent);
        const livePreview = document.querySelector('.tool-draft-preview').textContent;
        if (!liveButton) throw new Error('未显示实时确认按钮');
        await window.services.getToolConversations();
        const stored = (await window.services.getToolConversations()).find(item => item.id === currentConversationId);
        const leakedPublicRecord = window.services.getConversations().find(item => item.id === currentConversationId);
        restoreConversation(stored);
        const replayButtons = document.querySelectorAll('.tool-confirm-button').length;
        liveButton.click();
        await new Promise(resolve => setTimeout(resolve, 20));
        const afterDetachedClick = stats.confirmed;
        document.getElementById('promptInput').value = '测试工具请重新准备';
        await sendMessage();
        const button = document.querySelector('.tool-confirm-button');
        button.click(); button.click();
        await new Promise(resolve => setTimeout(resolve, 30));
        return { stats, replayButtons, afterDetachedClick, livePreview,
            injected: !!window.__injected, dynamicTags: document.querySelectorAll('.tool-result-card img,.tool-result-card script').length,
            confirmationPersisted: JSON.stringify(stored).includes('memory-only'), publicRecord: !!leakedPublicRecord,
            resultText: document.getElementById('chatContainer').textContent };
    })()`);
    assert.deepStrictEqual(errors, [], '插件加载与工具流程不应出现 renderer 错误');
    assert.strictEqual(result.stats.executed, 2);
    assert.strictEqual(result.stats.confirmed, 1, '仅实时按钮点击可确认，双击不得重复提交');
    assert.strictEqual(result.stats.delegated, 0, '提供工具接口的插件应返回结果，不退化成普通跳转');
    assert.strictEqual(result.replayButtons, 0, '历史回放不恢复确认按钮');
    assert.strictEqual(result.afterDetachedClick, 0, '已离开会话的旧卡片不能提交');
    assert.strictEqual(result.injected, false);
    assert.strictEqual(result.dynamicTags, 0, '结果正文、标题等须使用 textContent');
    assert.strictEqual(result.confirmationPersisted, false);
    assert.strictEqual(result.publicRecord, false, '工具聊天不得经过会输出完整值的普通插件存储');
    for (const value of ['account@example.test', 'recipient@example.test', 'copy@example.test', 'hidden@example.test', '中文主题', '草稿正文', '附件.txt']) {
        assert.ok(result.livePreview.includes(value), `完整草稿确认卡缺少 ${value}`);
    }
    assert.ok(result.resultText.includes('服务器已接受'));
    win.destroy();
    console.log(JSON.stringify({ ok: true, tests: 'tool routing, safe DOM, complete preview, explicit once-only confirm, history replay, private history' }));
    app.exit(0);
}

async function parentMain() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanrenjz-assistant-tool-electron-'));
    const binary = require('electron');
    const env = { ...process.env, SANRENJZ_ASSISTANT_TOOL_TEST_ROOT: temp, SANRENJZ_USER_DATA: path.join(temp, 'user-data'), SANRENJZ_TEST_HIDDEN: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(binary, [__filename, '--child'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    let timedOut = false;
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 45000);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    clearTimeout(timer);
    console.log(output.trim());
    // 只在原生子进程已经结束后清理父进程分配的独立目录。
    const resolved = path.resolve(temp);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(resolved).startsWith('sanrenjz-assistant-tool-electron-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.ok(!timedOut, '隐藏 Electron 验证超时');
    assert.strictEqual(code, 0, '隐藏 Electron 验证失败');
}

if (process.argv.includes('--child')) childMain().catch(error => { console.error(error.stack); require('electron').app.exit(1); });
else parentMain().catch(error => { console.error(error.stack); process.exitCode = 1; });
