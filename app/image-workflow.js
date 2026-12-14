'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { checkFiles } = require('./file-actions');
const { assertPluginAvailable } = require('./plugin-uninstall');
const { waitForPluginWindowReady } = require('./plugin_runtime/plugin-window-ready');

function planImages(settings, paths) {
    const { width, format, quality, number, prefix } = settings || {};
    if (!Number.isInteger(width) || width<1 || width>8192 || !['png','jpg','webp'].includes(format)
        || !Number.isInteger(quality) || quality<1 || quality>100 || typeof number!=='boolean'
        || typeof prefix!=='string' || !/^[\p{L}\p{N}_ -]{0,32}$/u.test(prefix)) throw new Error('请检查尺寸、格式、质量和文件名前缀。');
    if (!paths.length || paths.some(p=>!/\.(png|jpe?g|bmp|webp)$/i.test(p))) throw new Error('请选择 PNG、JPEG、BMP 或 WebP 文件。');
    const used = new Set();
    const rows = paths.map(source=>{
        const base = path.parse(source).name;
        let name = base + '.' + format, n = 1;
        while (used.has(name.toLowerCase())) name = base + '-' + (++n) + '.' + format;
        used.add(name.toLowerCase());
        return {source,name};
    }).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    return rows.map((row,i)=>({...row,after:prefix+(number ? String(i+1).padStart(3,'0')+'-' : '')+row.name}));
}

async function runImages(manager, input, settings, parent, signal, progress) {
    const paths = await checkFiles(input);
    const rows = planImages(settings,paths);
    const plugin = path.join(manager.pluginDir,'sanrenjz-tools-image-optimizer');
    const name = '图片优化器';
    const installed = (await manager.getPluginList()).filter(p=>p.name===name);
    if (installed.length!==1 || installed[0].path!==plugin || fs.lstatSync(plugin).isSymbolicLink()) throw new Error('请安装图片优化器并检查是否有同名插件。');
    assertPluginAvailable(plugin);
    const config = JSON.parse(fs.readFileSync(path.join(plugin,'plugin.json'),'utf8'));
    if (config.pluginName!==name || config.main!=='index.html') throw new Error('图片优化器入口已变化。');
    const url = pathToFileURL(path.join(plugin,'index.html')).href;
    // 批量改名始终使用随宿主交付的模块，仅对本次新生成的副本生效。
    const batch = require('./software/sanrenjz-tools-file-batch/batch-service');
    const existing = manager.pluginWindows.get(name);
    const own = !existing || existing.isDestroyed();
    const win = own ? await manager.createPluginWindow(plugin,config,{startHidden:true}) : existing;
    let folder, completed = 0;
    try {
        await waitForPluginWindowReady(win.webContents);
        if (win.webContents.getURL() !== url || !await win.webContents.executeJavaScript("typeof window.renderWorkflowImage==='function'")) {
            throw new Error('请更新图片优化器后再运行。');
        }
        signal.throwIfAborted();
        folder = await fs.promises.mkdtemp(path.join(parent,'三人聚智-图片-'));
        const copies = [];
        for (const row of rows) {
            signal.throwIfAborted();
            const payload = JSON.stringify({ source:row.source, width:settings.width, format:settings.format, quality:settings.quality });
            const data = await win.webContents.executeJavaScript('location.href === '+JSON.stringify(url)+' && window.renderWorkflowImage('+payload+')');
            if (!(data instanceof Uint8Array) || !data.length) throw new Error('图片编码失败。');
            signal.throwIfAborted();
            const file = path.join(folder,row.name);
            await fs.promises.writeFile(file,data,{flag:'wx'});
            copies.push(file);
            progress(++completed);
        }
        signal.throwIfAborted();
        if (settings.number || settings.prefix) {
            const plan = batch.planRename(copies,{prefix:settings.prefix,number:settings.number,padding:3});
            if (plan.length!==rows.length || plan.some((p,i)=>p.after!==rows[i].after)) throw new Error('命名预览发生变化。');
            batch.executeRename(plan);
        }
        return {folder,completed, outputs:rows.map(row=>path.join(folder,row.after))};
    } catch (error) {
        if (!folder && !signal.aborted) throw error;
        return {folder,completed,error:signal.aborted ? '工作流已停止。' : '工作流未完成，请检查图片、输出空间及文件名。已生成的副本予以保留。'};
    } finally {
        if (own && !win.isDestroyed() && !win.isVisible()) win.destroy();
    }
}
module.exports = { runImages, planImages };
