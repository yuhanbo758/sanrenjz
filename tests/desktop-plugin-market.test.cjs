const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { zipSync, strToU8 } = require('fflate');
const { PluginMarket, cosLink } = require('../app/plugin-market');
const { createMergedHost } = require('../app/merged-host');

const paidOrderToken = crypto.randomUUID();
const shop = 'https://shop.sanrenjz.com';
const downloadUrl = 'https://xz.sanrenjz.com/Download/MarketFixture.zip';
function suite(t, mode, type = 'tools', pythonEntry = 'main.py') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sjz-market-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const userData = path.join(root, 'user');
    const toolsDir = path.join(root, 'tools');
    for (const dir of [userData, toolsDir]) fs.mkdirSync(dir);
    const parent = 'fixture';
    const entryId = type === 'tools' ? 'tools:fixture' : 'python:fixture/' + pythonEntry;
    const state = { member: false, grants: 0, starts: 0, hidden: false };
    const manager = { pluginDir: toolsDir, pluginProcesses: new Map(), pluginWindows: new Map(),
        async getPluginList() {
            return fs.readdirSync(toolsDir).filter(x => !x.startsWith('.')).map(folder => {
                const dir = path.join(toolsDir, folder);
                const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json')));
                return { path: dir, name: manifest.pluginName, version: manifest.version };
            });
        },
        async runPlugin() { state.starts++; return { success: true }; }
    };
    const host = createMergedHost({ app: { getPath: () => userData }, appRoot: root,
        ipcMain: { handle() {} }, getManager: () => manager, loadSettings: () => ({ pythonMode: 'none' }),
        saveSettings() {}, refresh() {}, send() {} });
    function prepare(version = '1.0.0', folder = parent) {
        const files = type === 'tools' ? { 'plugin.json': JSON.stringify({ pluginName: '市场测试', main: 'page.html', version }),
            'page.html': '<p>fixture</p>' } : { 'settings.json': JSON.stringify({ name: '市场测试', main_file: pythonEntry, version }),
            [pythonEntry]: 'print("fixture")' };
        const bytes = Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [folder + '/' + name, strToU8(content)]))));
        state.bytes = bytes;
        state.item = { productId: 'fixture', entryId, engine: type, name: '市场测试', description: '描述', pricingMode: mode,
            version, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
            detailUrl: '/product/fixture', ...(mode === 'paid' ? {} : { downloadUrl }) };
    }
    prepare();
    const secret = crypto.randomBytes(32);
    const safeStorage = { isEncryptionAvailable: () => true,
        encryptString(value) {
            const cipher = crypto.createCipheriv('aes-256-ctr', secret, Buffer.alloc(16));
            return Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
        },
        decryptString(value) {
            const cipher = crypto.createDecipheriv('aes-256-ctr', secret, Buffer.alloc(16));
            return Buffer.concat([cipher.update(value), cipher.final()]).toString();
        }
    };
    const market = new PluginMarket({ shop, userData, safeStorage, host: () => host,
        request: async (url, order) => {
            if (url === '/api/plugin-market') return { items: [state.item] };
            assert.equal(url, '/api/plugin-market/fixture/download');
            state.grants++;
            if (!state.member && order?.checkoutToken !== paidOrderToken) throw Object.assign(new Error('购买'), { code: 'purchase_required' });
            return { ...state.item, downloadUrl };
        },
        download: async link => { assert.equal(link, downloadUrl); return Readable.from(state.bytes); }
    });
    return { root, userData, toolsDir, state, host, prepare, market, entryId };
}

for (const type of ['tools', 'python']) {
    for (const mode of ['free', 'freemium', 'paid']) {
        test(type + ' / ' + mode + '：实际解包、安装并确认市场状态', async t => {
            const { state, market, host, entryId } = suite(t, mode, type);
            assert.equal((await market.list())[0].installed, false);
            if (mode === 'paid') {
                assert.deepEqual(await market.install('fixture'), { purchaseRequired: true });
                assert.equal((await host.list(true)).length, 0);
                state.member = true;
            }
            assert.deepEqual(await market.install('fixture'), { installed: true });
            const row = (await market.list())[0];
            assert.equal(row.installed, true);
            assert.equal(row.entryId, entryId);
            assert.equal(row.update, false);
            assert.equal(state.starts, 0);
            if (type === 'tools') {
                await host.run(row.entryId);
                assert.equal(state.starts, 1);
            }
            if (mode === 'paid') assert.equal(market.customerLink(row), '');
        });
    }
}
test('Python .pyw 商品保持真实入口标识', async t => {
    const { market } = suite(t, 'free', 'python', '界面.pyw');
    assert.equal((await market.install('fixture')).installed, true);
    const item = (await market.list())[0];
    assert.equal(item.entryId, 'python:fixture/界面.pyw');
    assert.equal(item.installed, true);
});
test('固定链接手动更新保留 .runtime，旧 CDN 包、错商品包和回退版本均不覆盖安装', async t => {
    const { state, userData, toolsDir, prepare, market } = suite(t, 'paid');
    await market.install('fixture', { manualUrl: downloadUrl });
    assert.ok(!fs.readFileSync(path.join(userData, 'market-installs.json'), 'utf8').includes(downloadUrl));
    const runtime = path.join(toolsDir, 'fixture', '.runtime');
    fs.mkdirSync(runtime);
    fs.writeFileSync(path.join(runtime, 'user.txt'), '保留');
    const oldBytes = state.bytes;
    prepare('1.1.0');
    assert.equal((await market.list())[0].update, true);
    state.bytes = oldBytes;
    await assert.rejects(market.install('fixture', { update: true }), /校验失败|大小不符/);
    prepare('1.1.0', 'wrong-plugin');
    await assert.rejects(market.install('fixture', { update: true }), /不符/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(toolsDir, 'fixture', 'plugin.json'))).version, '1.0.0');
    prepare('1.1.0');
    assert.deepEqual(await market.install('fixture', { update: true }), { installed: true });
    assert.equal(fs.readFileSync(path.join(runtime, 'user.txt'), 'utf8'), '保留');
    assert.equal(state.grants, 0);
    prepare('1.0.0');
    await assert.rejects(market.install('fixture', { update: true }), /没有可安装的更新/);
});
test('单次购买交付绑定包，同时限制用户粘贴的网址', async t => {
    const { market } = suite(t, 'paid');
    for (const bad of ['file:///a.zip', 'http://xz.sanrenjz.com/Download/a.zip', 'https://xz.sanrenjz.com.example.com/Download/a.zip',
        'https://xz.sanrenjz.com/Download/%2e%2e%2fa.zip']) assert.throws(() => cosLink(bad));
    assert.deepEqual(await market.install('fixture', { order: { orderId: '1', checkoutToken: paidOrderToken } }), { installed: true });
    assert.equal(market.customerLink((await market.list())[0]), downloadUrl);
});
