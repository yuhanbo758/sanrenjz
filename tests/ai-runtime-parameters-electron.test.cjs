const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

async function childMain() {
    const { app, BrowserWindow, ipcMain, session } = require('electron');
    const root = process.env.AI_PARAMETERS_TEST_ROOT;
    assert(root && path.isAbsolute(root));
    app.setPath('userData', path.join(root, 'userData'));
    app.disableHardwareAcceleration();
    app.on('window-all-closed', () => {});
    const requests = [];
    const server = http.createServer((request, response) => {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
            const payload = JSON.parse(body);
            requests.push(payload);
            if (Object.prototype.hasOwnProperty.call(payload, 'temperature')) {
                response.writeHead(400);
                response.end('Only the default temperature is supported');
            } else if (payload.stream) {
                response.writeHead(200, { 'content-type': 'text/event-stream' });
                response.end('data: {"choices":[{"delta":{"content":"共享调用通过"}}]}\n\ndata: [DONE]\n\n');
            } else {
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify({ choices: [{ message: { content: '共享调用通过' } }] }));
            }
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const config = { schemaVersion: 1, providers: [{ id: 'fixture', name: '测试供应商',
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        models: [{ id: 'gpt-6.1-terra', capabilities: ['text'] }] }],
        selections: { text: { providerId: 'fixture', modelId: 'gpt-6.1-terra' } } };
    ipcMain.on('plugin-storage-get', event => { event.returnValue = {}; });
    ipcMain.handle('plugin-storage-get-async', (_event, name) => {
        assert.equal(name, 'AI 共享配置中心');
        return config;
    });
    ipcMain.handle('plugin-secret-get', (_event, name) => {
        assert.equal(name, 'AI 共享配置中心');
        return { value: 'fixture-key', encryptionAvailable: true };
    });
    await app.whenReady();
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        callback({ cancel: !details.url.startsWith(config.providers[0].baseUrl + '/') });
    });
    const pluginRoot = process.env.AI_PARAMETERS_PLUGIN_ROOT || path.resolve(__dirname, '../app/software');
    const page = path.join(root, 'fixture.html');
    fs.writeFileSync(page, '<!doctype html><html><body>隔离参数回归</body></html>', 'utf8');
    try {
        for (const folder of ['sanrenjz.tools-ai', 'sanrenjz-tools-ai-writing']) {
            const window = new BrowserWindow({ show: false, webPreferences: {
                nodeIntegration: true, contextIsolation: false, backgroundThrottling: false,
                preload: path.join(pluginRoot, folder, 'preload.js')
            } });
            try {
                const errors = [];
                window.webContents.on('preload-error', (_event, _file, error) => errors.push(error.message));
                await window.loadFile(page);
                const result = await window.webContents.executeJavaScript(folder === 'sanrenjz.tools-ai'
                    ? `(async () => {
                        const stream = await window.services.callAPI('你好', { provider: 'shared:fixture', value: 'gpt-6.1-terra' }, []);
                        const reader = stream.getReader();
                        let text = '';
                        while (true) { const { done, value } = await reader.read(); if (done) break; text += value; }
                        return text;
                    })()`
                    : `(async () => (await window.aiAPI.complete({ stream: false, messages: [{ role: 'user', content: '你好' }] })).text)()`);
                assert.deepEqual(errors, []);
                assert.equal(result, '共享调用通过');
            } finally { window.destroy(); }
        }
        assert.equal(requests.length, 2);
        assert(requests.every(payload => payload.model === 'gpt-6.1-terra' && !('temperature' in payload)));
        console.log('共享参数 Electron 验收通过：助手与写作真实 preload、主进程 IPC、本地 HTTP');
    } finally {
        await new Promise(resolve => server.close(resolve));
        app.quit();
    }
}

async function parentMain() {
    const parent = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'sanrenjz-ai-parameters-'));
    let output = '', timedOut = false;
    try {
        const env = { ...process.env, AI_PARAMETERS_TEST_ROOT: root, APPDATA: path.join(root, 'appData') };
        delete env.ELECTRON_RUN_AS_NODE;
        delete env.NODE_OPTIONS;
        const child = spawn(require('electron'), [__filename, '--child'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk.toString('utf8'); });
        const timer = setTimeout(() => { timedOut = true; child.kill(); }, 30000);
        let code;
        try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
        finally { clearTimeout(timer); }
        assert.equal(timedOut, false, output);
        assert.equal(code, 0, output);
        assert.match(output, /共享参数 Electron 验收通过/);
        console.log(output.trim());
    } finally {
        // 仅由父进程在 Electron 退出后清理本次独立测试目录。
        assert.equal(path.dirname(path.resolve(root)), parent);
        assert(path.basename(root).startsWith('sanrenjz-ai-parameters-') && !fs.lstatSync(root).isSymbolicLink());
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

(process.argv.includes('--child') ? childMain() : parentMain()).catch(error => {
    console.error(error);
    if (process.argv.includes('--child')) require('electron').app.exit(1);
    else process.exitCode = 1;
});
