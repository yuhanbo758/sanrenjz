(() => {
    const ipc = require('electron').ipcRenderer;
    const sheet = document.createElement('dialog');
    sheet.id = 'file-actions';
    sheet.setAttribute('aria-labelledby','file-title');
    sheet.innerHTML = '<header><strong id="file-title">处理文件</strong><button type="button" aria-label="取消">×</button></header>' +
        '<div class="file-summary"></div><section></section><p role="status"></p>';
    document.body.append(sheet);
    const status = sheet.querySelector('p'), choices = sheet.querySelector('section');
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    let version = 0, busy = false;
    function reset() { version++; choices.replaceChildren(); sheet.querySelector('.file-summary').textContent = ''; }
    sheet.oncancel = e => { if (busy) e.preventDefault(); };
    sheet.onclose = () => { if (!sheet.open) reset(); };
    sheet.querySelector('button').onclick = () => { if (!busy) sheet.close(); };
    async function present(paths) {
        if (busy || document.querySelector('dialog[open]:not(#file-actions)')) return;
        reset();
        const ticket = version;
        if (!sheet.open) sheet.showModal();
        status.textContent = '正在识别本地文件…';
        try {
            const result = await ipc.invoke('host:files', paths);
            if (ticket !== version || !sheet.open) return;
            if (!result.success) throw new Error(result.error);
            const summary = sheet.querySelector('.file-summary');
            const names = [...new Set(paths)].map(p => require('path').basename(p));
            summary.textContent = names.slice(0, 2).join('、') + (names.length > 2 ? ' 等' : '') + ' · ' + result.count + ' 个文件';
            summary.title = names.join('\n');
            status.textContent = result.choices.length ? '本地工具先预览。Python 程序另行确认，有权修改原件。' : '尚未安装可处理这些文件的工具。';
            for (const choice of result.choices) {
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.action = choice.id;
                button.textContent = choice.label;
                const detail = document.createElement('small');
                detail.textContent = choice.name + '  ›';
                button.append(detail);
                button.onclick = async () => {
                    if (busy || ticket !== version) return;
                    busy = true;
                    status.textContent = '正在发送至' + choice.name + '…';
                    try {
                        const response = await ipc.invoke('host:files', paths, choice.id);
                        if (!response.success) throw new Error(response.error);
                        window.searchLibrary.record(response.searchKey);
                        sheet.close();
                        if (location.pathname.endsWith('search-window.html')) await ipc.invoke('hide-search-window', { restoreFocus: false });
                        if (location.pathname.endsWith('super-panel.html')) await ipc.invoke('close-super-panel');
                        if (window.loadPlugins) window.loadPlugins(true);
                    } catch (error) { status.textContent = error.message; }
                    finally { busy = false; }
                };
                choices.append(button);
            }
            choices.firstChild?.focus();
        } catch (error) { if (ticket === version) status.textContent = error.message; }
    }
    const receive = files => present(Array.from(files, file => file.path || ''));
    picker.onchange = () => { receive(picker.files); picker.value = ''; };
    function isFile(e) { return e.dataTransfer?.types.includes('Files'); }
    document.addEventListener('dragover', e => {
        if (!isFile(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        document.body.classList.add('file-hover');
    }, true);
    document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('file-hover'); }, true);
    document.addEventListener('drop', e => {
        document.body.classList.remove('file-hover');
        if (!isFile(e)) return;
        e.preventDefault();
        e.stopPropagation();
        receive(e.dataTransfer.files);
    }, true);
    window.fileDrop = { present, choose: () => picker.click(), dismiss: () => { if (!busy && sheet.open) sheet.close(); } };
})();
