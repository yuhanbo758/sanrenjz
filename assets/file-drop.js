(() => {
    const ipc = require('electron').ipcRenderer;
    const sheet = document.createElement('dialog');
    sheet.id = 'file-actions';
    sheet.setAttribute('aria-labelledby','file-title');
    sheet.innerHTML = '<header><strong id="file-title">处理文件</strong><button type="button" aria-label="取消">×</button></header>' +
        '<div class="file-summary"></div><div class="file-ask"><input id="file-intent" maxlength="1600" aria-label="文件处理需求"><button type="button" id="file-assist">操作助手</button></div><section></section><p role="status"></p>';
    document.body.append(sheet);
    const status = sheet.querySelector('p'), choices = sheet.querySelector('section');
    const intent = sheet.querySelector('#file-intent'), assist = sheet.querySelector('#file-assist');
    intent.onkeydown = e => {
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (!e.repeat) assist.click();
    };
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    let version = 0, busy = false;
    function reset() { version++; intent.value = ''; assist.disabled = true; assist.onclick = null; choices.replaceChildren(); sheet.querySelector('.file-summary').textContent = ''; }
    sheet.oncancel = e => { if (busy) e.preventDefault(); };
    sheet.onclose = () => { if (!sheet.open) reset(); };
    sheet.querySelector('button').onclick = () => { if (!busy) sheet.close(); };
    async function present(paths) {
        if (document.getElementById('action-desk')?.open) return window.actionDesk.files(paths);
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
            const send = async (action, name) => {
                if (busy || ticket !== version) return;
                busy = true;
                status.textContent = '正在发送至' + name + '…';
                try {
                    const response = await ipc.invoke('host:files', paths, action);
                    if (!response.success) throw new Error(response.error);
                    if (response.searchKey) window.searchLibrary.record(response.searchKey);
                    sheet.close();
                    if (location.pathname.endsWith('search-window.html')) await ipc.invoke('hide-search-window', { restoreFocus: false });
                    if (location.pathname.endsWith('super-panel.html')) await ipc.invoke('close-super-panel');
                    if (window.loadPlugins) window.loadPlugins(true);
                } catch (error) { status.textContent = error.message; }
                finally { busy = false; }
            };
            intent.placeholder = paths.every(p=>/\.(xlsx|csv|tsv)$/i.test(p)) ? '例如，按编号去重并合并表格' :
                paths.every(p=>/\.(png|jpe?g|bmp|webp)$/i.test(p)) ? '例如，缩至 1200 像素并转成 WebP' : '描述需求，或直接查看推荐操作';
            assist.disabled = false;
            assist.onclick = () => send({id:'assistant',goal:intent.value.trim()},'操作助手');
            for (const choice of result.choices) {
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.action = choice.id;
                button.textContent = choice.label;
                const detail = document.createElement('small');
                detail.textContent = choice.name + '  ›';
                button.append(detail);
                button.onclick = () => send(choice.id,choice.name);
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
