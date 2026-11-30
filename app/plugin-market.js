const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { extractZip, findRoots, inside } = require('./plugin-import');
const { comparePluginVersions } = require('./plugin_store');

const MAX_SIZE = 512 * 1024 * 1024;
const COS = 'https://xz.sanrenjz.com';
function cosLink(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('请输入有效的 COS 下载链接'); }
    if (url.origin !== COS || url.username || url.password || url.hash || url.search ||
        !/^\/Download\/[A-Za-z0-9._-]+\.zip$/i.test(url.pathname)) throw new Error('请输入程序小店提供的 COS 插件 ZIP 链接');
    return url.href;
}

function parseItem(raw, shop) {
    const detail = new URL(raw.detailUrl, shop);
    if (!raw.detailUrl || detail.origin !== new URL(shop).origin || detail.username || detail.password || detail.hash ||
        !/^\/(?:tools|python|product)\/[^/]+\/?$/i.test(detail.pathname)) throw new Error('市场商品详情地址无效');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(raw.productId || '') || !['tools', 'python'].includes(raw.engine) ||
        !['free', 'freemium', 'paid'].includes(raw.pricingMode) || typeof raw.entryId !== 'string' ||
        !raw.entryId.startsWith(raw.engine + ':')) throw new Error('市场商品标识无效');
    const parts = raw.entryId.slice(raw.engine.length + 1).split('/');
    if (parts.some(part => !part || part === '.' || part === '..' || /[\\<>:"|?*\u0000-\u001f]/.test(part)) ||
        (raw.engine === 'tools' ? parts.length !== 1 : parts.length < 2 || !/\.(?:pyw?|enc)$/i.test(parts.at(-1)))) {
        throw new Error('市场插件入口无效');
    }
    if (!Number.isSafeInteger(raw.size) || raw.size <= 0 || raw.size > MAX_SIZE || !/^[a-f0-9]{64}$/i.test(raw.sha256) ||
        typeof raw.version !== 'string' || raw.version.length > 80 || comparePluginVersions(raw.version, raw.version) !== 0) {
        throw new Error('市场插件缺少有效的版本或包校验信息');
    }
    if (raw.pricingMode === 'paid' && raw.downloadUrl) throw new Error('付费商品目录包含无效的公开下载字段');
    return { productId: raw.productId, entryId: raw.entryId, engine: raw.engine, name: String(raw.name || '').slice(0, 150),
        description: String(raw.description || '').slice(0, 1500), version: raw.version, pricingMode: raw.pricingMode,
        detailUrl: detail.href, size: raw.size, sha256: raw.sha256.toLowerCase(),
        downloadUrl: raw.downloadUrl ? cosLink(raw.downloadUrl) : '' };
}

function checkArchive(archive, directory, item) {
    extractZip(archive, directory);
    const roots = findRoots(directory);
    const expected = item.entryId.slice(item.engine.length + 1);
    const expectedRoot = path.join(directory, expected.split('/')[0]);
    if (fs.readdirSync(directory).length !== 1 || roots.length !== 1 || roots[0].engine !== item.engine ||
        roots[0].path !== expectedRoot) throw new Error('ZIP 中的插件目录或类型与该商品不符');
    const tools = item.engine === 'tools';
    const manifest = JSON.parse(fs.readFileSync(path.join(expectedRoot, tools ? 'plugin.json' : 'settings.json'), 'utf8'));
    const entry = tools ? manifest.main : manifest.main_file;
    if (String(manifest.version || '') !== item.version || typeof entry !== 'string' || !entry ||
        !inside(expectedRoot, path.resolve(expectedRoot, entry)) || !fs.statSync(path.resolve(expectedRoot, entry)).isFile() ||
        (!tools && path.relative(directory, path.resolve(expectedRoot, entry)).split(path.sep).join('/') !== expected)) {
        throw new Error('插件清单的版本或程序入口与商品不符');
    }
    return expectedRoot;
}

async function saveVerified(readable, destination, item) {
    const hash = crypto.createHash('sha256');
    let size = 0;
    const verify = new Transform({ transform(chunk, encoding, callback) {
        size += chunk.length;
        if (size > item.size) { callback(new Error('插件包大小不符')); return; }
        hash.update(chunk);
        callback(null, chunk);
    } });
    await pipeline(readable, verify, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    if (size !== item.size || hash.digest('hex') !== item.sha256) throw new Error('插件包校验失败，下载节点可能尚未刷新，请稍后重试');
}

function cosStream(url) {
    return new Promise((resolve, reject) => {
        // COS 请求独立于商店分区，会员会话和订单凭据只送至 shop。
        const request = https.get(cosLink(url), { headers: { 'Cache-Control': 'no-cache' } }, response => {
            if (response.statusCode !== 200) {
                response.resume(); reject(new Error('COS 下载失败（HTTP ' + response.statusCode + '）')); return;
            }
            resolve(response);
        });
        request.setTimeout(30000, () => request.destroy(new Error('COS 下载超时，请稍后重试')));
        request.on('error', reject);
    });
}

class PluginMarket {
    constructor({ shop, userData, request, host, download = cosStream, safeStorage }) {
        Object.assign(this, { shop, userData, request, host, download, safeStorage });
        this.pending = new Set();
        this.receiptFile = path.join(userData, 'market-installs.json');
    }
    async catalog() {
        const response = await this.request('/api/plugin-market');
        if (!Array.isArray(response.items)) throw new Error('无法读取插件市场列表');
        const items = response.items.map(row => parseItem(row, this.shop));
        if (new Set(items.map(x => x.productId)).size !== items.length || new Set(items.map(x => x.entryId)).size !== items.length) {
            throw new Error('插件市场中存在重复商品或重复的插件标识');
        }
        return items;
    }
    receipts() {
        try {
            const obj = JSON.parse(fs.readFileSync(this.receiptFile, 'utf8'));
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error();
            return obj;
        } catch (error) {
            if (error.code === 'ENOENT') return {};
            throw new Error('无法读取安装登记，请检查用户数据目录');
        }
    }
    record(item, customerLink) {
        const temp = this.receiptFile + '.' + crypto.randomUUID();
        const receipts = this.receipts();
        const receipt = { entryId: item.entryId, version: item.version, sha256: item.sha256 };
        if (customerLink && this.canSaveLink()) receipt.savedLink = this.safeStorage.encryptString(customerLink).toString('base64');
        receipts[item.productId] = receipt;
        try {
            fs.writeFileSync(temp, JSON.stringify(receipts), { mode: 0o600, flag: 'wx' });
            fs.renameSync(temp, this.receiptFile);
        } finally { fs.rmSync(temp, { force: true }); }
    }
    canSaveLink() {
        return this.safeStorage?.isEncryptionAvailable() === true &&
            !(process.platform === 'linux' && this.safeStorage.getSelectedStorageBackend?.() === 'basic_text');
    }
    customerLink(item) {
        const receipt = this.receipts()[item.productId];
        if (!this.canSaveLink() || receipt?.entryId !== item.entryId || !receipt.savedLink) return '';
        try { return cosLink(this.safeStorage.decryptString(Buffer.from(receipt.savedLink, 'base64'))); }
        catch { return ''; }
    }
    async item(productId) {
        const item = (await this.catalog()).find(x => x.productId === productId);
        if (!item) throw new Error('此插件已下架，请刷新市场');
        return item;
    }
    async list() {
        const items = await this.catalog();
        const installed = await this.host().list(true);
        const receipts = this.receipts();
        return items.map(item => {
            const local = installed.find(x => x.id === item.entryId);
            const receipt = Object.hasOwn(receipts, item.productId) ? receipts[item.productId] : null;
            const version = local && (local.version || (receipt?.entryId === local.id && receipt.version));
            const { downloadUrl, ...publicItem } = item;
            return { ...publicItem, installed: Boolean(local), installedVersion: version || '',
                update: Boolean(local && comparePluginVersions(item.version, version) === 1) };
        });
    }
    async install(productId, { manualUrl, order, update = false } = {}) {
        const item = await this.item(productId);
        if (this.pending.has(item.entryId)) throw new Error('此插件正在安装');
        this.pending.add(item.entryId);
        let workspace;
        try {
            const local = (await this.host().list(true)).find(x => x.id === item.entryId);
            if (local && !update) return { installed: true, alreadyInstalled: true };
            if (local && comparePluginVersions(item.version, local.version) !== 1) throw new Error('当前没有可安装的更新');
            let link = item.downloadUrl;
            let customerLink = item.pricingMode === 'paid' && update ? this.customerLink(item) : '';
            if (manualUrl) {
                if (item.pricingMode !== 'paid') throw new Error('此商品不需要输入下载链接');
                customerLink = cosLink(manualUrl);
            }
            if (customerLink) link = customerLink;
            if (!link) {
                let grant;
                try { grant = await this.request('/api/plugin-market/' + item.productId + '/download', order || {}); }
                catch (error) { if (error.code === 'purchase_required') return { purchaseRequired: true }; throw error; }
                if (grant.sha256 !== item.sha256 || grant.size !== item.size || grant.version !== item.version ||
                    grant.entryId !== item.entryId) throw new Error('商品版本已变更，请刷新后重试');
                link = cosLink(grant.downloadUrl);
                if (order && item.pricingMode === 'paid') customerLink = link;
            }
            workspace = fs.mkdtempSync(path.join(this.userData, 'market-install-'));
            const archive = path.join(workspace, 'package.zip');
            await saveVerified(await this.download(link), archive, item);
            const root = checkArchive(archive, path.join(workspace, 'unpacked'), item);
            await this.host().importMarketRoot(root, item, Boolean(local && update));
            const installed = (await this.host().list(true)).find(x => x.id === item.entryId && x.version === item.version);
            if (!installed) throw new Error('插件已导入，但尚未在本机目录中确认版本，请刷新');
            this.record(item, customerLink);
            return { installed: true };
        } finally {
            this.pending.delete(item.entryId);
            if (workspace) fs.rmSync(workspace, { recursive: true, force: true });
        }
    }
}

module.exports = { PluginMarket, cosLink, parseItem, checkArchive, cosStream, saveVerified };
