'use strict';
// Real search renderer + actual PluginManager, with native visibility/focus replaced
// by deterministic events so the regression never steals the user's desktop focus.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.SANRENJZ_FOCUS_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('Parent must allocate an isolated test root');
app.setPath('userData', path.join(root, 'profile'));
process.env.SANRENJZ_USER_DATA = app.getPath('userData');
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const states = new WeakMap(); let focused = null;
function activate(win) {
    const previous = focused; focused = win;
    if (previous && previous !== win && !previous.isDestroyed()) previous.emit('blur');
    if (win && !win.isDestroyed()) win.emit('focus');
}
app.on('browser-window-created', (_event, win) => {
    const state = { visible: false }; states.set(win, state);
    win.show = () => { state.visible = true; activate(win); };
    win.showInactive = () => { state.visible = true; };
    win.focus = () => { if (state.visible) activate(win); };
    win.hide = () => { const wasFocused = focused === win; state.visible = false; if (wasFocused) activate(null); };
    win.isVisible = () => state.visible;
    win.isFocused = () => focused === win;
    win.on('closed', () => { if (focused === win) focused = null; });
});
const PluginManager = require('../app/software_manager');
const main = fs.readFileSync(process.env.SANRENJZ_FOCUS_MAIN || path.resolve(__dirname, '../main.js'), 'utf8');
const helperStart = main.indexOf('const searchPluginLaunchHandoffs = new WeakMap();');
const helperEnd = main.indexOf('// 创建搜索浮窗', helperStart);
const listenerStart = main.indexOf('const createdSearchWindow = searchWindow;');
const listenerEnd = main.indexOf('return searchWindow;', listenerStart);
assert(helperStart >= 0 && helperEnd > helperStart && listenerStart >= 0 && listenerEnd > listenerStart);
let restores = 0;
const context = vm.createContext({
    searchWindow: null, isPinned: false, macTextInsertion: { isInserting: false }, lastSearchHotkeyTime: 0,
    Date, process: { platform: 'darwin' }, console, fs, path, ipcMain, mergedHost: null, pluginManager: null, mainWindow: { isDestroyed: () => false }, autoRegisterPluginSuperPanelActions() {},
    restoreFocusToLastActiveWindow() { restores++; activate(null); }
});
vm.runInContext(main.slice(helperStart, helperEnd), context);
const runStart = main.indexOf("ipcMain.handle('run-plugin'");
const runEnd = main.indexOf('// 停止插件', runStart);
assert(runStart >= 0 && runEnd > runStart);
vm.runInContext(main.slice(runStart, runEnd), context);
const pluginName = '红果短剧隔离窗口';
const pluginDir = path.join(root, 'fixture-plugin');
fs.mkdirSync(pluginDir, { recursive: true });
const feature = { code: 'focus-fixture', explain: '短剧搜索', cmds: ['红果', '红果命令'], mode: 'none' };
const hiddenFeature = { code: 'hidden-fixture', explain: '隐藏入口', cmds: ['红果隐藏'], mode: 'none', startHidden: true };
fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({ pluginName, main: 'index.html', features: [feature, hiddenFeature] }));
fs.writeFileSync(path.join(pluginDir, 'index.html'), '<!doctype html><p>isolated fixture</p><script>window.entries=[];window.exports={"focus-fixture":{mode:"none",args:{enter(code){window.entries.push(code)}}},"hidden-fixture":{mode:"none",args:{enter(code){window.entries.push(code)}}}};</script>');
const catalog = { version: 1, plugins: [{ name: pluginName, path: pluginDir, engine: 'tools', features: [feature], description: '隔离红果启动验收' }], contents: [{ type: 'content', contentType: 'command', pluginName, pluginPath: pluginDir, title: '红果命令', preview: '短剧搜索', featureCode: feature.code, command: '红果命令' }, { type: 'content', contentType: 'command', pluginName, pluginPath: pluginDir, title: '红果隐藏', preview: '隐藏入口', featureCode: hiddenFeature.code, command: '红果隐藏' }] };
let manager;
ipcMain.handle('search-catalog-get', () => catalog);
ipcMain.handle('get-pin-status', () => false);
ipcMain.handle('get-plugin-pin-status-window', () => false);
ipcMain.handle('plugin-storage-get-async', () => null);
ipcMain.handle('plugin-storage-set-async', () => true);
ipcMain.handle('hide-search-window', (_event, options = {}) => {
    const win = context.searchWindow;
    if (win && !win.isDestroyed()) { const visible = win.isVisible(); win.hide(); if (visible && options.restoreFocus !== false) context.restoreFocusToLastActiveWindow(); }
});
const cases = [], errors = [];
process.on('unhandledRejection', error => errors.push(String(error)));
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label) { const deadline = Date.now() + 10000; while (Date.now() < deadline) { if (await fn()) return; await delay(25); } throw new Error(label); }
async function searchWindow() {
    const win = new BrowserWindow({ show: false, width: 600, height: 400, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
    context.searchWindow = win;
    vm.runInContext(`(()=>{${main.slice(listenerStart, listenerEnd)}})()`, context);
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    await win.loadFile(path.resolve(__dirname, '../search-window.html'));
    await until(() => win.webContents.executeJavaScript('plugins.length===1'), 'real search catalog did not initialize');
    win.show(); return win;
}
const timeout = setTimeout(() => { console.error('search focus regression timed out'); app.exit(1); }, 35000);
app.whenReady().then(async () => {
    app.dock?.hide();
    manager = new PluginManager(null, { loadSettings: () => ({}) });
    context.pluginManager = manager;
    try {
        let priorWindow;
        for (const [kind, reuse] of [['plugin', false], ['content', true], ['content', false], ['plugin', true]]) {
            if (!reuse) { manager.stopPlugin(pluginName); await delay(20); priorWindow = null; }
            const search = await searchWindow();
            const currentBefore = manager.pluginWindows.get(pluginName);
            const beforeEntries = currentBefore && !currentBefore.isDestroyed() ? await currentBefore.webContents.executeJavaScript('window.entries.length') : 0;
            await search.webContents.executeJavaScript(`searchInput.value='红果';searchInput.dispatchEvent(new Event('input',{bubbles:true}));flushSearch();selectedIndex=filteredResults.findIndex(result=>result.type===${JSON.stringify(kind)});if(selectedIndex<0)throw Error('missing result type');document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));true;`);
            await until(() => { const plugin = manager.pluginWindows.get(pluginName); return plugin && !plugin.isDestroyed() && !plugin.webContents.isLoadingMainFrame(); }, 'plugin window not created');
            const plugin = manager.pluginWindows.get(pluginName);
            await until(() => plugin.webContents.executeJavaScript(`window.entries.length===${beforeEntries + 1}`), 'feature entry was not delivered');
            await delay(1300); // Covers the real 500 ms blur-hide and 800 ms focus schedules.
            assert(!plugin.isDestroyed() && plugin.isVisible() && plugin.isFocused(), 'plugin must remain alive, visible and focused');
            assert.equal(restores, 0, 'search launch must not restore the previous application');
            assert(!search.isDestroyed() && !search.isVisible(), 'successful search source hides without being torn down on blur');
            assert(!manager.pluginCleanupTimers.has(pluginName), 'no cleanup timer after successful focus handoff');
            if (reuse) assert.equal(plugin, priorWindow, 'same native plugin window must be reused');
            priorWindow = plugin;
            cases.push({ resultType: kind, reused: reuse, restoredPreviousApp: restores, entries: beforeEntries + 1 });
            // A queued blur after hide must not restore old focus or destroy the source.
            search.emit('blur'); assert.equal(restores, 0); assert(!search.isDestroyed());
            search.close();
        }
        manager.stopPlugin(pluginName);
        const hiddenSearch = await searchWindow();
        await hiddenSearch.webContents.executeJavaScript(`searchInput.value='红果隐藏';searchInput.dispatchEvent(new Event('input',{bubbles:true}));flushSearch();selectedIndex=filteredResults.findIndex(result=>result.featureCode==='hidden-fixture');if(selectedIndex<0)throw Error('missing hidden result');document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));true;`);
        await until(() => { const plugin = manager.pluginWindows.get(pluginName); return plugin && !plugin.isDestroyed() && !plugin.webContents.isLoadingMainFrame(); }, 'hidden feature window not created');
        const hiddenPlugin = manager.pluginWindows.get(pluginName);
        await until(() => hiddenPlugin.webContents.executeJavaScript('window.entries.includes("hidden-fixture")'), 'hidden feature entry not dispatched');
        await delay(1000);
        assert(!hiddenPlugin.isVisible() && !hiddenPlugin.isDestroyed()); assert(!hiddenSearch.isVisible()); assert.equal(restores, 0);
        cases.push({ resultType: 'content', startHidden: true, remainedHidden: true }); hiddenSearch.close();
        assert.deepEqual(errors, []);
        fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ success: true, cases, errors, nativeWindowsHidden: true, realSearchRenderer: true, realPluginManager: true }, null, 2));
        console.log('PASS: real Enter opens plugin and command results, new/reused windows retain focus across blur timers');
        manager.stopPlugin(pluginName); clearTimeout(timeout); app.exit(0);
    } catch (error) {
        fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ success: false, cases, errors, error: error.stack }, null, 2));
        console.error(error); manager.stopPlugin(pluginName); clearTimeout(timeout); app.exit(1);
    }
});
