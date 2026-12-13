(() => {
    const ipc = require('electron').ipcRenderer;
    const view = document.getElementById('market-view');
    const cards = document.getElementById('market-products');
    const status = document.getElementById('market-status');
    const search = document.getElementById('search-box');
    const filter = document.getElementById('market-filter');
    const price = document.getElementById('market-pricing');
    filter.onchange = price.onchange = render;
    const dialog = document.getElementById('market-purchase-dialog');
    const activation = document.getElementById('market-license-dialog');
    const key = document.getElementById('market-card-key');
    let activationItem;
    const input = document.getElementById('market-download-url');
    const pricing = { free: '完全免费', freemium: '可选付费', paid: '完全付费' };
    let items = [], pendingPurchase, generation = 0;
    const working = new Set();
    async function call(channel, ...args) {
        const result = await ipc.invoke('market:' + channel, ...args);
        if (result?.success === false) throw new Error(result.error);
        return result;
    }
    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }
    function button(label, action, primary = false) {
        const node = element('button', primary ? 'market-primary' : '', label);
        node.type = 'button';
        node.onclick = () => action().catch(error => showNotification('插件市场', error.message, 'error'));
        return node;
    }
    function render() {
        const q = search.value.trim().toLowerCase();
        filter.querySelector('[value=update]').textContent = '可更新 (' + items.filter(p => p.update).length + ')';
        const results = items.filter(p => {
            if (filter.value === 'update' && !p.update) return false;
            if (filter.value === 'installed' && !p.installed) return false;
            if (filter.value === 'new' && p.installed) return false;
            if (price.value !== 'all' && price.value !== p.pricingMode) return false;
            return [p.name, p.description, p.entryId, p.engine === 'tools' ? '效率工具' : 'py程序', pricing[p.pricingMode]]
                .some(text => String(text || '').toLowerCase().includes(q));
        });
        cards.replaceChildren();
        for (const p of results) {
            const card = element('article', 'plugin-card market-card');
            const head = element('div', 'plugin-header');
            const icon = element('div', 'plugin-logo', p.name.charAt(0));
            const title = element('div', 'plugin-title-section');
            title.append(element('h3', '', p.name), element('span', 'market-type',
                (p.engine === 'tools' ? '效率工具' : 'py程序') + ' · ' + pricing[p.pricingMode]));
            head.append(icon, title);
            const actions = element('div', 'plugin-actions');
            actions.append(button('详情', () => call('details', p.productId)));
            if (p.installed) actions.append(button('运行', async () => {
                const installed = await ipc.invoke('unified:list', { includeHidden: true });
                const local = installed.find(item => item.id === p.entryId);
                if (!local) { await window.refreshPluginMarket(); throw new Error('插件已从本机移除'); }
                await window.runUnifiedPlugin(local);
            }, true));
            if (p.installed && p.pricingMode === 'freemium') {
                if (p.active) actions.append(element('span', 'market-type', '已激活'));
                else if (!p.activationAvailable) actions.append(element('span', 'market-type', '当前宿主尚未配置验签公钥'));
                else actions.append(button('激活', async () => { activationItem = p; key.value = ''; activation.showModal(); }));
            }
            if (!p.installed || p.update) {
                const label = p.update ? '更新' : '安装';
                const action = button(working.has(p.productId) ? '处理中…' : label, () => install(p, p.update), !p.installed);
                action.disabled = working.has(p.productId);
                actions.append(action);
            }
            card.append(head, element('p', '', p.description), element('span', 'plugin-info',
                p.update ? '已安装 ' + p.installedVersion + ' · 可更新至 ' + p.version : '版本 ' + p.version), actions);
            cards.append(card);
        }
        status.textContent = results.length ? '共 ' + results.length + ' 个插件' : items.length ? '没有找到匹配的插件' : '暂无已上架的插件';
    }
    window.refreshPluginMarket = async () => {
        const ticket = ++generation;
        status.textContent = '正在读取插件市场…';
        try {
            const data = await call('list');
            if (ticket !== generation) return;
            items = data;
            render();
        } catch (error) {
            if (ticket !== generation) return;
            items = [];
            cards.replaceChildren();
            status.textContent = error.message + '，可点击刷新市场重试。';
        }
    };
    async function install(item, update, manualUrl) {
        if (working.has(item.productId)) return;
        working.add(item.productId);
        render();
        try {
            const result = await call('install', item.productId, { update, manualUrl });
            if (result.purchaseRequired) {
                pendingPurchase = { item, update };
                input.value = '';
                document.getElementById('market-purchase-title').textContent = item.name;
                dialog.showModal();
                return;
            }
            if (dialog.open) dialog.close();
            showNotification(update ? '插件已更新' : '插件已安装',
                result.activationPending ? item.name + '，会员功能待联网激活。' : item.name, 'success');
            await loadPlugins(true);
            await window.refreshPluginMarket();
        } finally {
            working.delete(item.productId);
            if (items.length) render();
        }
    }
    document.getElementById('market-url-install').onclick = async () => {
        if (!pendingPurchase) return;
        if (!input.value.trim()) { input.focus(); return; }
        try { await install(pendingPurchase.item, pendingPurchase.update, input.value.trim()); }
        catch (error) { showNotification('安装失败', error.message, 'error'); }
    };
    document.getElementById('market-buy').onclick = async () => {
        if (!pendingPurchase) return;
        try { await call('purchase', pendingPurchase.item.productId, { update: pendingPurchase.update }); dialog.close(); }
        catch (error) { showNotification('购买', error.message, 'error'); }
    };
    document.getElementById('market-close').onclick = () => dialog.close();
    const pair = document.getElementById('account-pair-btn');
    const showPair = account => { pair.hidden = !account?.authenticated; pair.style.display = account?.authenticated ? 'block' : 'none'; };
    if (typeof accountState !== 'undefined') showPair(accountState);
    ipc.on('account:changed', (_e, data) => showPair(data));
    pair.onclick = () => call('pair-browser').catch(e => showNotification('配对本机浏览器', e.message, 'error'));
    document.getElementById('market-license-close').onclick = () => activation.close();
    activation.onclose = () => { key.value = ''; activationItem = null; };
    document.getElementById('market-license-submit').onclick = async e => {
        if (!activationItem) return;
        const submit = e.currentTarget;
        submit.disabled = true;
        try { await call('activate', activationItem.productId, key.value.trim()); activation.close(); await window.refreshPluginMarket(); }
        catch (error) { showNotification('激活未完成', error.message, 'error'); }
        finally { submit.disabled = false; }
    };
    document.getElementById('market-license-buy').onclick = () => {
        if (activationItem) call('details', activationItem.productId).catch(e => showNotification('购买激活码', e.message, 'error'));
    };
    ipc.on('market:activated', () => { if (!view.hidden) window.refreshPluginMarket(); });
    dialog.onclose = () => { input.value = ''; pendingPurchase = null; };
    document.getElementById('market-refresh').onclick = window.refreshPluginMarket;
    search.addEventListener('input', () => { if (!view.hidden && items.length) render(); });
    ipc.on('market:result', async (_event, result) => {
        if (result.error) { showNotification('插件安装', result.error, 'error'); return; }
        showNotification('插件已安装', '付款已确认，可在插件市场直接运行。', 'success');
        await loadPlugins(true);
        if (!view.hidden) await window.refreshPluginMarket();
    });
})();
