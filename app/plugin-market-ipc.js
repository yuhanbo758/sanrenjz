const crypto = require('crypto');
const http = require('http');
const { PluginMarket } = require('./plugin-market');
const { DeviceLicenses } = require('./plugin-market-license');

function marketRequest(net, shop, getSession, getHeaders = async () => ({})) {
    const origin = new URL(shop).origin;
    const requestJson = async (apiPath, body) => {
        if (!/^\/api\/account\/(?:csrf|device\/(?:challenge|bind|pair-start))$/.test(apiPath) &&
            !/^\/api\/plugin-market(?:\/[A-Za-z0-9_-]+\/(?:download|activate))?$/.test(apiPath)) throw new Error('市场接口无效');
        const session = getSession();
        const headers = await getHeaders(apiPath);
        if (body !== undefined) {
            const cookies = await session.cookies.get({ url: origin });
            const csrf = cookies.find(x => ['__Host-srj_csrf', 'srj_csrf_test'].includes(x.name));
            headers['X-Account-CSRF'] = csrf?.value || (await requestJson('/api/account/csrf')).csrfToken;
            headers.Origin = origin;
            headers['Content-Type'] = 'application/json';
        }
        return new Promise((resolve, reject) => {
            const request = net.request({ url: origin + apiPath, session, useSessionCookies: true,
                method: body === undefined ? 'GET' : 'POST', redirect: 'error' });
            const timer = setTimeout(() => { reject(new Error('插件市场请求超时')); request.abort(); }, 20000);
            request.on('error', () => { clearTimeout(timer); reject(new Error('无法连接程序小店')); });
            request.setHeader('Accept', 'application/json');
            request.setHeader('Cache-Control', 'no-cache');
            for (const [key, value] of Object.entries(headers)) request.setHeader(key, value);
            request.on('response', response => {
                const chunks = [];
                let size = 0;
                const failed = () => { clearTimeout(timer); reject(new Error('插件市场响应中断')); };
                response.on('error', failed);
                response.on('aborted', failed);
                response.on('data', chunk => {
                    size += chunk.length;
                    if (size > 4 * 1024 * 1024) { failed(); request.abort(); return; }
                    chunks.push(chunk);
                });
                response.on('end', () => {
                    clearTimeout(timer);
                    let data;
                    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
                    catch { reject(new Error('程序小店返回无效的市场数据')); return; }
                    if (response.statusCode < 200 || response.statusCode >= 300) {
                        const err = new Error(response.statusCode === 429 ? '访问频繁，请稍后重试' : '程序小店未能完成请求（HTTP ' + response.statusCode + '）');
                        if (typeof data.code === 'string') err.code = data.code;
                        err.status = response.statusCode;
                        reject(err); return;
                    }
                    resolve(data);
                });
            });
            if (body !== undefined) request.write(JSON.stringify(body));
            request.end();
        });
    };
    return requestJson;
}

function registerPluginMarket({ ipcMain, app, net, safeStorage, shop, getSession, host, getMainWindow, openShop, send, getHeaders,
    openExternal, pluginEntryId, getAccount }) {
    const request = marketRequest(net, shop, getSession, getHeaders);
    let service, licenses, automatic, pairServer, lastActivationCheck = 0, lastActivationAccount;
    const authority = () => licenses ||= new DeviceLicenses(app.getPath('userData'), safeStorage);
    const market = () => service ||= new PluginMarket({ shop, host, safeStorage, userData: app.getPath('userData'),
        request });
    async function bindDevice() {
        const key = authority().identity();
        const { challenge } = await request('/api/account/device/challenge', {});
        if (!/^[a-f0-9]{64}$/.test(challenge)) throw new Error('设备绑定挑战无效');
        const signature = crypto.sign(null, Buffer.from('sanrenjz-device-bind:' + challenge), key.privateKey).toString('base64url');
        const result = await request('/api/account/device/bind', { challenge, publicKey: key.publicKey, signature });
        if (result.deviceKeyHash !== key.hash) throw new Error('未能在商店确认本机身份');
        return key;
    }
    async function activate(item, cardKey) {
        if (item.pricingMode !== 'freemium') throw new Error('此插件无需功能激活');
        if (!authority().canVerify()) throw new Error('此版本尚未配置插件授权验签公钥');
        if (!(await host().list(true)).some(p => p.id === item.entryId)) throw new Error('请先安装插件');
        if (authority().active(item.entryId, item.productId)) return { active: true };
        const device = cardKey ? authority().identity() : await bindDevice();
        const reply = await request('/api/plugin-market/' + item.productId + '/activate', {
            deviceKeyHash: device.hash, ...(cardKey ? { cardKey } : {}) });
        authority().store(item, reply.license, device);
        return { active: true };
    }
    async function autoActivate(snapshot, force = false) {
        if (!getAccount || automatic || !snapshot?.authenticated || snapshot.verificationFailed || snapshot.shopMember !== true) return;
        const accountId = snapshot.user?._id || snapshot.user?.id || snapshot.user?.username;
        if (!force && accountId === lastActivationAccount && Date.now() - lastActivationCheck < 180000) return;
        lastActivationAccount = accountId;
        lastActivationCheck = Date.now();
        automatic = (async () => {
            for (const item of await market().list()) {
                if (item.installed && item.pricingMode === 'freemium' && !authority().active(item.entryId, item.productId)) {
                    await activate(item);
                    send('market:activated', { productId: item.productId });
                }
            }
        })();
        try { await automatic; } finally { automatic = null; }
    }
    async function pairBrowser() {
        const device = await bindDevice();
        const { ticket } = await request('/api/account/device/pair-start', {});
        if (!/^[a-f0-9]{64}$/.test(ticket)) throw new Error('无效的浏览器配对令牌');
        pairServer?.close();
        const key = crypto.randomBytes(16).toString('hex');
        let used = false;
        const server = http.createServer((req, res) => {
            const port = server.address()?.port;
            let callback;
            try { callback = new URL(req.url || '/', 'http://127.0.0.1'); } catch { res.writeHead(400).end(); return; }
            const challenge = callback.searchParams.get('challenge');
            if (used || req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + port || callback.pathname !== '/' + key ||
                !/^[a-f0-9]{64}$/.test(challenge || '')) { res.writeHead(404).end(); return; }
            used = true;
            const proof = crypto.sign(null, Buffer.from('sanrenjz-browser-pair:' + ticket + ':' + challenge), device.privateKey).toString('base64url');
            const next = new URL('/api/account/device/pair', shop);
            next.hash = new URLSearchParams({ ticket, proof }).toString();
            res.writeHead(303, { Location: next.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
            server.close();
        });
        pairServer = server;
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
        const timer = setTimeout(() => server.close(), 120000);
        timer.unref();
        server.once('close', () => { clearTimeout(timer); if (pairServer === server) pairServer = null; });
        const url = new URL('/api/account/device/pair', shop);
        url.hash = new URLSearchParams({ ticket, key, port: String(server.address().port) }).toString();
        try { await openExternal(url.href); } catch (error) { server.close(); throw error; }
        return { success: true };
    }
    const checkouts = new Map();
    async function checkout(productId, update) {
        const old = checkouts.get(productId);
        if (old && !old.isDestroyed()) { old.focus(); return; }
        const item = await market().item(productId);
        const nonce = crypto.randomBytes(16).toString('hex');
        const url = new URL(item.detailUrl);
        url.searchParams.set('marketCheckout', nonce);
        const win = openShop(url.href, item.name);
        const contents = win.getBrowserView().webContents;
        checkouts.set(productId, win);
        let busy = false, finished = false;
        const check = async () => {
            if (busy || finished || contents.isDestroyed()) return;
            let where;
            try { where = new URL(contents.getURL()); } catch { return; }
            if (where.origin !== url.origin) return;
            busy = true;
            try {
                // 在已知 shop 页面读取一次性交付回执，再由 shop 后端核对订单和商品。
                const raw = await contents.executeJavaScript("location.origin === " + JSON.stringify(url.origin) +
                    " ? sessionStorage.getItem('sjz-market-checkout-result') : null");
                if (!raw || typeof raw !== 'string' || raw.length > 4096) return;
                const result = JSON.parse(raw);
                if (result.marketCheckout !== nonce || result.productId !== productId ||
                    typeof result.orderId !== 'string' || !result.orderId || typeof result.checkoutToken !== 'string' || !result.checkoutToken) return;
                const receipt = { orderId: result.orderId, checkoutToken: result.checkoutToken };
                const installed = await market().install(productId, { order: receipt, update });
                if (!installed.installed) throw new Error('付款已完成，尚未取得交付凭据，请稍后重试');
                finished = true;
                clearInterval(timer);
                send('market:result', { installed: true, productId });
                if (!contents.isDestroyed()) await contents.executeJavaScript("if (location.origin === " + JSON.stringify(url.origin) +
                    ") sessionStorage.removeItem('sjz-market-checkout-result')");
            } catch (error) {
                if (!finished) {
                    // 用户可在此窗口刷新商品或订单页重试，不重新创建付款订单。
                    clearInterval(timer);
                    send('market:result', { productId, error: '尚未完成安装，请保留订单页并刷新重试。' + error.message });
                }
            } finally { busy = false; }
        };
        const timer = setInterval(check, 3000);
        timer.unref?.();
        contents.on('did-finish-load', check);
        contents.on('did-navigate-in-page', check);
        win.once('closed', () => {
            clearInterval(timer);
            checkouts.delete(productId);
        });
    }
    const handlers = {
        'market:list': async () => {
            const items = await market().list();
            const activationAvailable = authority().canVerify();
            return items.map(item => ({ ...item, activationAvailable,
                active: item.pricingMode === 'freemium' && authority().active(item.entryId, item.productId) }));
        },
        'market:details': async productId => {
            const item = await market().item(productId);
            openShop(item.detailUrl, item.name);
            return { success: true };
        },
        'market:install': async (productId, options) => {
            const result = await market().install(productId, { manualUrl: options?.manualUrl, update: options?.update === true });
            if (result.installed && getAccount) {
                const item = await market().item(productId);
                if (item.pricingMode === 'freemium') {
                    try { await autoActivate(await getAccount(), true); }
                    catch { return { ...result, activationPending: true }; }
                }
            }
            return result;
        },
        'market:activate': async (productId, cardKey) => {
            if (typeof cardKey !== 'string' || cardKey.length > 160) throw new Error('激活码无效');
            return activate(await market().item(productId), cardKey.trim());
        },
        'market:pair-browser': pairBrowser,
        'market:purchase': async (productId, options) => { await checkout(productId, options?.update === true); return { success: true }; }
    };
    ipcMain.handle('market:licensed', async event => {
        if (event.senderFrame !== event.sender.mainFrame || !pluginEntryId) return false;
        const id = await pluginEntryId(event.sender);
        return !!id && authority().active(id);
    });
    for (const [channel, action] of Object.entries(handlers)) {
        ipcMain.handle(channel, async (event, ...args) => {
            const window = getMainWindow();
            if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) {
                return { success: false, error: '请从三人聚智主界面操作' };
            }
            try { return await action(...args); }
            catch (error) { return { success: false, error: error.message }; }
        });
    }
    return { autoActivate };
}

module.exports = { registerPluginMarket, marketRequest };
