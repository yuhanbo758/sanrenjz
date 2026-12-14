'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { waitForPluginWindowReady } = require('./plugin_runtime/plugin-window-ready');

const { assertPluginAvailable } = require('./plugin-uninstall');
const { entryKey } = require('./search_utils');

const tools = {
    image: ['sanrenjz-tools-image-optimizer', '图片优化器'],
    pdf: ['sanrenjz-tools-pdf-studio', 'PDF 页面工作台'],
    table: ['sanrenjz-tools-csv-data', 'CSV 数据表'],
    batch: ['sanrenjz-tools-file-batch', '文件批处理中心']
};

function fileOptions(paths) {
    const actions = [];
    function add(tool, id, label) { actions.push({ tool, id, label }); }
    if (paths.length && paths.every(item => /\.(png|jpe?g|gif|webp|ico|bmp)$/i.test(item))) {
        add('image', 'image-compressor', '压缩图片');
        add('image', 'image-converter', '转换图片格式');
        add('image', 'image-resizer', '调整图片尺寸');
    } else if (paths.length && paths.every(item => /\.pdf$/i.test(item))) {
        add('pdf', 'merge', paths.length > 1 ? '排序与合并 PDF' : '提取或旋转 PDF 页面');
        add('pdf', 'split', '逐页拆分 PDF');
    } else if (paths.length === 1 && /\.(csv|tsv|json)$/i.test(paths[0])) {
        add('table', 'csv-table', '查看与整理表格');
    }
    if (paths.length) {
        add('batch', 'batch-renamer', '预览批量重命名');
        add('batch', 'file-checksum', '文件校验');
    }
    return actions;
}

async function checkFiles(input) {
    if (!Array.isArray(input) || !input.length || input.length > 100) throw new Error('一次请选择 1 至 100 个本地文件。');
    if (input.some(p => typeof p !== 'string' || !path.isAbsolute(p) || /[\0\r\n]/.test(p)
        || /^[\\/]{2}/.test(p))) throw new Error('仅支持本地文件路径。');
    const paths = [...new Set(input.map(p => path.resolve(p)))];
    const stats = await Promise.all(paths.map(p => fs.promises.lstat(p).catch(() => null)));
    if (stats.some(s => !s?.isFile())) throw new Error('文件不可用，请移除目录、链接或已移动的文件后重试。');
    return paths;
}

// 只按本次文件和本机已装目录生成动作，渲染进程无法指定插件路径或脚本。
async function resolveActions(manager, input) {
    const paths = await checkFiles(input);
    const installed = await manager.getPluginList();
    const actions = [];
    for (const option of fileOptions(paths)) {
        const [folder, name] = tools[option.tool];
        const target = path.join(manager.pluginDir, folder);
        const plugin = installed.find(item => item.path === target && item.name === name);
        if (plugin && installed.filter(item => item.name === name).length === 1) {
            actions.push({ id: option.id, name, label: option.label, target });
        }
    }
    return { paths, actions };
}

const pending = new Set();
async function handleFiles(manager, input, actionId) {
    try {
        const { paths, actions } = await resolveActions(manager, input);
        if (actionId === undefined) return { success: true, count: paths.length,
            choices: actions.map(({ id, label, name }) => ({ id, label, name })) };
        const action = actions.find(a => a.id === actionId);
        if (!action) throw new Error('此操作不适用于所选文件，或对应插件已移除。');
        const { name, target } = action;
        if (pending.has(name)) throw new Error('正在接收上一批文件，请稍后再试。');
        pending.add(name);
        try {
            assertPluginAvailable(target);
            const config = JSON.parse(await fs.promises.readFile(path.join(target, 'plugin.json'), 'utf8'));
            if (config.pluginName !== name || config.main !== 'index.html' || (await fs.promises.lstat(target)).isSymbolicLink()) {
                throw new Error('插件入口已变化，请检查插件安装。');
            }
            const win = await manager.createPluginWindow(target, config);
            await waitForPluginWindowReady(win.webContents);
            // 复用窗口时还要确认页面没有跳转到外站或其他同名插件。
            const url = pathToFileURL(path.join(target, config.main)).href;
            if (win.webContents.getURL().split(/[?#]/)[0] !== url) throw new Error('插件页面已变化，请关闭插件后重试。');
            const payload = JSON.stringify({ action: action.id, paths });
            const result = await win.webContents.executeJavaScript(
                '(location.href.split(/[?#]/)[0] === ' + JSON.stringify(url) + ') && window.receiveHostFiles?.(' + payload + ')');
            if (!result) throw new Error('此插件版本暂不支持接收文件，请更新插件。');
            if (result.error) throw new Error(result.error);
            if (result.count !== paths.length) throw new Error('部分文件未能加载，请检查插件内的提示。');
            return { success: true, count: result.count, name, searchKey: entryKey(['tools:' + path.basename(target)]) };
        } finally { pending.delete(name); }
    } catch (error) {
        const internal = error.code || error.stack?.includes('executeJavaScript') || error instanceof SyntaxError;
        return { success: false, error: internal ? '无法打开文件或插件，请检查文件和插件状态。' : error.message };
    }
}
module.exports = { fileOptions, checkFiles, handleFiles };
