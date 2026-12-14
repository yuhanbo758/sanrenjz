(() => {
    const byId = id => document.getElementById(id);
    const panel = byId('dashboard'), list = byId('dashboard-list');
    const editor = byId('dashboard-editor'), groupInput = byId('dashboard-group');
    const library = window.searchLibrary;
    let commands = [], editing, dragging, request = 0;
    const launching = new Set();
    const report = error => showNotification('工作台', error.message, 'error');
    function read() {
        try { return library.read(); }
        catch (error) { report(error); return { items: {} }; }
    }
    function save(change) {
        try { library.save(change); return true; }
        catch (error) { report(error); return false; }
    }
    function button(label, title, action) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.title = title;
        b.setAttribute('aria-label', title);
        b.onclick = action;
        return b;
    }
    function star(p, saved) {
        const active = !!saved?.favorite;
        const b = button(active ? '★' : '☆', active ? '取消收藏' : '收藏到工作台', () =>
            save(next => { library.item(next, p.searchKey).favorite = !active; }));
        b.className = 'dashboard-star';
        b.setAttribute('aria-pressed', String(active));
        return b;
    }
    window.syncDashboard = () => {
        const { items } = read();
        const entries = new Map((cachedPlugins || []).map(p => [p.id, p]));
        document.querySelectorAll('#plugins-container .plugin-card').forEach(el => {
            const p = entries.get(el.dataset.pluginId);
            if (!p?.searchKey) return;
            el.querySelector('.dashboard-star')?.remove();
            el.querySelector('.plugin-header').append(star(p, items[p.searchKey]));
        });
        if (!panel.hidden) renderDashboard();
    };
    async function launch(p) {
        if (launching.has(p.searchKey)) return;
        launching.add(p.searchKey);
        try {
            if (p.contentType !== 'command') {
                await window.runUnifiedPlugin(p);
            } else {
                const features = p.featureCode ? [{ code: p.featureCode, cmd: p.command }] : [];
                const result = await ipcRenderer.invoke('unified:run', p.pluginId, { features });
                if (result?.success !== true) throw new Error(result?.error || '命令启动失败');
                library.record(p.searchKey);
                await loadPlugins(true);
            }
        } catch (error) { report(error); }
        finally { launching.delete(p.searchKey); }
    }
    function editGroup(key, items) {
        editing = key;
        groupInput.value = items[key].group || '';
        const names = new Set(Object.values(items).map(item => item.group).filter(Boolean));
        byId('dashboard-groups').replaceChildren(...Array.from(names, name => new Option(name, name)));
        editor.showModal();
    }
    editor.querySelector('form').onsubmit = e => {
        e.preventDefault();
        if (save(next => {
            const item = next.items[editing];
            if (!item?.favorite) throw new Error('此收藏已移除。');
            item.group = groupInput.value.trim();
        })) editor.close();
    };
    byId('dashboard-cancel').onclick = () => editor.close();
    function card(p, section, items, favorites) {
        const key = p.searchKey, saved = items[key];
        const box = document.createElement('article');
        box.className = 'desk-card';
        box.dataset.key = key;
        const name = p.title || p.name;
        const open = button('', '打开 ' + name, () => launch(p));
        open.className = 'desk-open';
        const sub = p.contentType === 'command' ? p.pluginName : p.engine === 'python' ? 'Python' : '效率工具';
        const url = p.logoUrl || (p.iconPath && require('url').pathToFileURL(p.iconPath).href);
        open.innerHTML = '<span class="desk-icon"></span><span><strong>' + escapeMarkup(name)
            + '</strong><small>' + escapeMarkup(saved?.alias || sub) + '</small></span>';
        const icon = open.firstChild;
        icon.textContent = name.slice(0, 1);
        if (url?.startsWith('file:')) {
            const img = new Image();
            img.alt = '';
            img.onload = () => icon.replaceChildren(img);
            img.src = url;
        }
        box.append(open);
        if (section === 'favorite') {
            box.draggable = true;
            box.ondragstart = e => {
                dragging = key;
                e.dataTransfer.setData('application/x-sanrenjz-entry', key);
                e.dataTransfer.effectAllowed = 'move';
            };
            box.ondragend = () => { dragging = null; };
            box.ondragover = e => { if (dragging) e.preventDefault(); };
            box.ondrop = e => {
                if (!dragging || dragging === key || !e.dataTransfer.types.includes('application/x-sanrenjz-entry')) return;
                e.preventDefault();
                const moved = dragging;
                dragging = null;
                const order = favorites.map(f => f.searchKey);
                const target = order.indexOf(key);
                if (!order.includes(moved) || target < 0) return;
                order.splice(order.indexOf(moved), 1);
                order.splice(target, 0, moved);
                save(next => {
                    next.items[moved].group = next.items[key].group || '';
                    order.forEach((id, index) => { if (next.items[id]) next.items[id].order = index; });
                });
            };
            box.append(button('分组', '设置分组', () => editGroup(key, items)));
        }
        if (section === 'running') box.append(button('日志', '查看日志', () => window.showRuntimeLogs(p)));
        box.append(star(p, saved));
        return box;
    }
    window.renderDashboard = () => {
        if (panel.hidden) return;
        const { items, remember, dashboardHome } = read();
        byId('dashboard-default').checked = !!dashboardHome;
        const plugins = cachedPlugins || [];
        const visible = new Set(plugins.map(p => p.id));
        // 仅沿用当前可见、仍安装的条目，不从历史恢复程序路径或命令参数。
        const entries = new Map();
        for (const p of [...plugins, ...commands]) {
            if (!p.searchKey || (p.pluginId && !visible.has(p.pluginId)) || entries.has(p.searchKey)) continue;
            entries.set(p.searchKey, p);
        }
        const all = [...entries.values()];
        const state = p => items[p.searchKey] || {};
        const favorites = all.filter(p => state(p).favorite).sort((a,b) => (state(a).order ?? Infinity) - (state(b).order ?? Infinity));
        const recent = all.filter(p => state(p).used).sort((a,b) => state(b).used - state(a).used);
        const words = searchWords(currentSearchText);
        const matches = p => {
            const text = [p.name, p.title, p.pluginName, state(p).alias, state(p).group, p.cardKeywords,
                ...(p.searchTerms || [])].join(' ').toLowerCase();
            return words.every(w => text.includes(w));
        };
        list.replaceChildren();
        function section(title, kind, rows, empty) {
            const heading = document.createElement('h3');
            heading.textContent = title;
            const grid = document.createElement('div');
            grid.className = 'desk-grid ' + kind;
            list.append(heading, grid);
            for (const p of rows) grid.append(card(p, kind, items, favorites));
            if (!rows.length) {
                grid.classList.add('desk-empty');
                grid.textContent = words.length ? '没有匹配的条目' : empty;
            }
        }
        const groups = new Map();
        for (const p of favorites.filter(matches)) {
            const group = state(p).group || '';
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(p);
        }
        if (!groups.size) groups.set('', []);
        for (const [group, rows] of groups) section(group ? '收藏 · ' + group : '我的收藏', 'favorite', rows, '点击插件卡片或快捷搜索结果旁的 ☆，将常用工具和命令放在这里。');
        section('最近使用', 'recent', recent.filter(matches).slice(0, 8), remember ? '成功打开的工具会显示在这里。' : '已关闭使用记录，可在快捷搜索的偏好中开启。');
        section('正在运行', 'running', plugins.filter(p => p.isRunning && matches(p)), '当前没有运行中的插件。');
    };
    window.openDashboard = async () => {
        const ticket = ++request;
        try {
            await loadPlugins(true);
            const catalog = await ipcRenderer.invoke('search-catalog-get');
            if (ticket !== request) return;
            commands = catalog.contents.filter(c => c.contentType === 'command');
            renderDashboard();
        } catch (error) { report(error); }
    };
    byId('dashboard-refresh').onclick = openDashboard;
    byId('dashboard-default').onchange = e => {
        if (!save(next => { next.dashboardHome = e.target.checked; })) renderDashboard();
    };
    byId('dashboard-drop').onclick = () => window.fileDrop.choose();
    window.addEventListener('library-updated', syncDashboard);
    window.addEventListener('focus', () => { if (!panel.hidden) openDashboard(); });
    syncDashboard();
    if (read().dashboardHome) document.querySelector('[data-engine="dashboard"]').click();
})();
