const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

if (!process.versions.electron) {
    require('node:test')('隐藏 Electron 主界面完成市场购买、安装与运行', async () => {
        const parent = fs.realpathSync(os.tmpdir());
        const root = fs.mkdtempSync(path.join(parent, 'sjz-market-electron-'));
        try {
            const { spawn } = require('node:child_process');
            const env = { ...process.env, APPDATA: root, SJZ_MARKET_TEST_ROOT: root };
            delete env.ELECTRON_RUN_AS_NODE;
            const child = spawn(require('electron'), [__filename], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            let output = '';
            child.stdout.on('data', chunk => { output += chunk; });
            child.stderr.on('data', chunk => { output += chunk; });
            const status = await new Promise((resolve, reject) => { child.on('close', resolve); child.on('error', reject); });
            assert.equal(status, 0, output.slice(-6000));
            assert.match(output, /market UI OK/);
        } finally {
            assert.equal(path.dirname(fs.realpathSync(root)), parent);
            assert.match(path.basename(root), /^sjz-market-electron-/);
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
        }
    });
} else {
    const { app, BrowserWindow, BrowserView, ipcMain, net, session, safeStorage } = require('electron');
    const http = require('node:http');
    const crypto = require('node:crypto');
    const { Readable } = require('node:stream');
    const { zipSync, strToU8 } = require('fflate');
    const { createMergedHost } = require('../app/merged-host');
    const { PluginMarket } = require('../app/plugin-market');
    const root = process.env.SJZ_MARKET_TEST_ROOT;
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    app.setPath('userData', root);
    app.disableHardwareAcceleration();
    const url = 'https://xz.sanrenjz.com/Download/desktopTest.zip';
    const bytes = Buffer.from(zipSync({ 'sample/plugin.json': strToU8(JSON.stringify({ pluginName: '样例', main: 'page.html', version: '1.0.0' })),
        'sample/page.html': strToU8('<p>sample</p>') }));
    const product = { productId: 'sample', name: '样例', engine: 'tools', entryId: 'tools:sample', version: '1.0.0', pricingMode: 'paid',
        detailUrl: '/product/sample', description: '市场测试样例', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    require.cache[require.resolve('../app/plugin-market')].exports.PluginMarket = class extends PluginMarket {
        constructor(opts) { super({ ...opts, download: async link => { assert.equal(link, url); return Readable.from(bytes); } }); }
    };
    const { registerPluginMarket } = require('../app/plugin-market-ipc');
    const timer = setTimeout(() => { console.error('market UI timeout'); app.exit(1); }, 40000);
    async function until(run, hint) {
        for (let i = 0; i < 120; i++) { if (await run()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
        throw new Error(hint);
    }
    (async () => {
        const bindChallenge = crypto.randomBytes(32).toString('hex'), ticket = crypto.randomBytes(32).toString('hex');
        const csrfToken = crypto.randomUUID();
        const checkoutToken = crypto.randomUUID();
        const browserChallenge = crypto.randomBytes(32).toString('hex');
        let boundDevice, pairPort, systemBrowser;
        const server = http.createServer(async (req, res) => {
            const json = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
            if (req.url === '/api/plugin-market') { json({ items: [product] }); return; }
            if (req.url === '/api/account/csrf') { json({ csrfToken }); return; }
            if (req.url === '/api/account/device/challenge') { json({ challenge: bindChallenge }); return; }
            if (req.url === '/api/account/device/bind') {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const body = JSON.parse(Buffer.concat(chunks)), der = Buffer.from(body.publicKey, 'base64');
                boundDevice = crypto.createPublicKey({ key: der, type: 'spki', format: 'der' });
                assert(crypto.verify(null, Buffer.from('sanrenjz-device-bind:' + bindChallenge), boundDevice, Buffer.from(body.signature, 'base64url')));
                json({ deviceKeyHash: crypto.createHash('sha256').update(der).digest('hex') }); return;
            }
            if (req.url === '/api/account/device/pair-start') { json({ ticket }); return; }
            if (req.url === '/api/account/device/pair') {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end('<button id="confirm">配对</button><script>const p=new URLSearchParams(location.hash.slice(1));document.getElementById("confirm").onclick=()=>location.replace("http://127.0.0.1:"+p.get("port")+"/"+p.get("key")+"?challenge=' + browserChallenge + '")</script>');
                return;
            }
            if (req.url.endsWith('/download')) {
                const data = [];
                for await (const chunk of req) data.push(chunk);
                const body = JSON.parse(Buffer.concat(data));
                assert.equal(req.headers['x-account-csrf'], csrfToken);
                if (body.checkoutToken === checkoutToken && body.orderId === 'this-order') json({ ...product, downloadUrl: url });
                else json({ code: 'purchase_required' }, 403);
                return;
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<p>隔离商品</p>');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const shop = 'http://127.0.0.1:' + server.address().port;
        await app.whenReady();
        session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: /^https?:/.test(details.url) &&
            !details.url.startsWith(shop + '/') && !(pairPort && details.url.startsWith('http://127.0.0.1:' + pairPort + '/')) }));
        const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
        const toolsDir = path.join(root, 'tools');
        fs.mkdirSync(toolsDir);
        let started = 0, orderView;
        const manager = { pluginDir: toolsDir, pluginProcesses: new Map(), pluginWindows: new Map(), async getPluginList() {
            return fs.existsSync(path.join(toolsDir, 'sample', 'plugin.json')) ? [{ name: '样例', path: path.join(toolsDir, 'sample'), version: '1.0.0' }] : [];
        }, async runPlugin() { started++; return { success: true }; } };
        const host = createMergedHost({ app, appRoot: root, ipcMain, getManager: () => manager, loadSettings: () => ({}),
            saveSettings() {}, refresh() {}, send() {} });
        ipcMain.handle('get-main-plugin-list', () => host.list());
        ipcMain.handle('account:me', () => ({ authenticated: false }));
        ipcMain.handle('get-settings', () => ({}));
        registerPluginMarket({ ipcMain, app, net, safeStorage, shop, getSession: () => session.defaultSession, host: () => host,
            getMainWindow: () => win, send: (channel, data) => win.webContents.send(channel, data),
            openExternal: async href => {
                pairPort = new URLSearchParams(new URL(href).hash.slice(1)).get('port');
                systemBrowser = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
                await systemBrowser.loadURL(href);
            }, openShop: href => {
                const popup = new BrowserWindow({ show: false });
                orderView = new BrowserView({ webPreferences: { backgroundThrottling: false } });
                popup.setBrowserView(orderView);
                orderView.webContents.loadURL(href);
                return popup;
            } });
        await win.loadFile(path.join(__dirname, '..', 'index.html'));
        const run = js => win.webContents.executeJavaScript(js);
        await run("document.querySelector('[data-engine=market]').click()");
        await until(() => run("document.querySelector('.market-card .market-primary')?.textContent === '安装'"), '市场未显示安装按钮');
        assert.equal(await run("document.querySelector('#plugins-container').hidden"), true);
        const filterBy = (id, value) => run("(()=>{const el=document.getElementById('" + id + "'); el.value='" + value + "'; el.dispatchEvent(new Event('change')); return document.querySelectorAll('.market-card').length})()");
        assert.equal(await filterBy('market-filter', 'update'), 0);
        assert.equal(await filterBy('market-filter', 'new'), 1);
        assert.equal(await filterBy('market-pricing', 'free'), 0);
        assert.equal(await filterBy('market-pricing', 'paid'), 1);
        assert.equal(await filterBy('market-filter', 'all'), 1);
        await run("document.querySelector('.market-card .market-primary').click()");
        await until(() => run("document.querySelector('#market-purchase-dialog').open"), '付费窗口未显示');
        await run("document.querySelector('#market-buy').click()");
        await until(() => orderView?.webContents.getURL().includes('marketCheckout='), '未打开商品页');
        await orderView.webContents.executeJavaScript("sessionStorage.setItem('sjz-market-checkout-result', JSON.stringify({productId:'sample',marketCheckout:new URL(location.href).searchParams.get('marketCheckout'),orderId:'this-order',checkoutToken:" + JSON.stringify(checkoutToken) + "}))");
        await until(() => run("document.querySelector('.market-card .market-primary')?.textContent === '运行'"), '支付后未自动安装');
        assert.equal(started, 0);
        await run("document.querySelector('.market-card .market-primary').click()");
        await until(() => started === 1, '运行入口未触发');
        await run("document.querySelector('[data-engine=tools]').click()");
        assert.equal(await run("document.querySelector('#market-view').hidden && !!document.querySelector('#plugins-container [data-plugin-id=\"tools:sample\"]')"), true);
        const paired = await run("require('electron').ipcRenderer.invoke('market:pair-browser')");
        assert.equal(paired.success, true, paired.error);
        await systemBrowser.webContents.executeJavaScript("document.querySelector('#confirm').click()");
        await until(() => new URLSearchParams(new URL(systemBrowser.webContents.getURL()).hash.slice(1)).has('proof'), '同机回环未生成设备签名');
        const proof = new URLSearchParams(new URL(systemBrowser.webContents.getURL()).hash.slice(1)).get('proof');
        assert(crypto.verify(null, Buffer.from('sanrenjz-browser-pair:' + ticket + ':' + browserChallenge), boundDevice, Buffer.from(proof, 'base64url')));
        assert(!BrowserWindow.getAllWindows().some(w => w.isVisible()));
        clearTimeout(timer);
        console.log('market UI OK');
        app.exit(0);
    })().catch(error => { console.error(error); app.exit(1); });
}
