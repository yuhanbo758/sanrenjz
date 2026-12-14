(() => {
    const storageKey = 'sanrenjz.search.preferences.v1';
    function read() {
        const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
        if (!saved) return { remember: true, items: {} };
        if (typeof saved.remember !== 'boolean' || !saved.items || Array.isArray(saved.items)
            || typeof saved.items !== 'object' || Object.values(saved.items).some(x => !x || typeof x.alias !== 'string'
                || !Number.isFinite(x.used) || !Number.isFinite(x.count))) throw new Error('搜索偏好损坏，已保留原记录。');
        return saved;
    }
    function item(next, key) {
        return next.items[key] ??= { favorite: false, alias: '', used: 0, count: 0 };
    }
    function save(change) {
        // 两个窗口共用原有偏好，写入前重新读取，避免用上次聚焦时的旧列表覆盖另一窗口。
        const next = read();
        change(next);
        let recent = 0;
        for (const [key, entry] of Object.entries(next.items).sort((a,b) => b[1].used - a[1].used)) {
            if (entry.used && ++recent > 50) entry.used = entry.count = 0;
            if (!entry.favorite) { delete entry.group; delete entry.order; }
            if (!entry.used && !entry.favorite && !entry.alias) delete next.items[key];
        }
        localStorage.setItem(storageKey, JSON.stringify(next));
        window.dispatchEvent(new Event('library-updated'));
        return next;
    }
    function record(key) {
        if (!key) return;
        try {
            if (!read().remember) return;
            save(next => {
                if (!next.remember) return;
                const entry = item(next, key);
                entry.used = Date.now();
                entry.count++;
            });
        } catch { /* 偏好保存失败不能将成功启动误报为业务失败。 */ }
    }
    window.searchLibrary = { read, item, save, record, storageKey };
    window.addEventListener('storage', e => {
        if (!e.key || e.key === storageKey) window.dispatchEvent(new Event('library-updated'));
    });
})();
