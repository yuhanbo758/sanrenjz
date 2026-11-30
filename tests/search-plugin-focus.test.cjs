'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const mainPath = path.resolve(process.env.SANRENJZ_FOCUS_MAIN || path.join(__dirname, '..', 'main.js'));
const source = fs.readFileSync(mainPath, 'utf8');
const baselinePath = path.resolve(__dirname, '../work/hongguo-quick-launch/installed-main.js');
function pieces(text) {
    const marker = 'const searchPluginLaunchHandoffs = new WeakMap();';
    const start = text.indexOf(marker), end = start < 0 ? -1 : text.indexOf('// 创建搜索浮窗', start);
    const listenersStart = text.indexOf('const createdSearchWindow = searchWindow;');
    const listenersEnd = text.indexOf('return searchWindow;', listenersStart);
    assert(listenersStart >= 0 && listenersEnd > listenersStart, 'Read actual search-window lifecycle source');
    return { handoff: start < 0 ? 'async function withSearchPluginLaunch(_event, launch) { return launch(); }' : text.slice(start, end), listeners: text.slice(listenersStart, listenersEnd) };
}
class Window extends EventEmitter {
    constructor() { super(); this.webContents = {}; this.visible = true; this.destroyed = false; this.hides = 0; this.focuses = 0; }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    hide() { this.visible = false; this.hides++; this.emit('blur'); }
    focus() { this.focuses++; }
    close() { this.destroyed = true; this.visible = false; this.emit('closed'); }
}
function fixture(text = source, platform = 'darwin') {
    const code = pieces(text);
    const context = vm.createContext({ searchWindow: null, isPinned: false, macTextInsertion: { isInserting: false }, lastSearchHotkeyTime: 0, process: { platform }, Date, console: { log() {} }, restoreCount: 0, restoreFocusToLastActiveWindow() { context.restoreCount++; } });
    vm.runInContext(code.handoff, context);
    const invoke = vm.runInContext('withSearchPluginLaunch', context);
    function attach(window = new Window()) {
        context.searchWindow = window;
        vm.runInContext(`(()=>{${code.listeners}})()`, context);
        return window;
    }
    return { context, invoke, attach };
}
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

test('old Mac search blur restores the previous app during plugin launch', { skip: !fs.existsSync(baselinePath) }, async () => {
    const f = fixture(fs.readFileSync(baselinePath, 'utf8')), search = f.attach();
    await f.invoke({ sender: search.webContents }, async () => { search.emit('blur'); return { success: true }; });
    assert.equal(f.context.restoreCount, 1); assert(search.destroyed, 'Baseline closes search before the launch request finishes');
});

test('Mac handoff suppresses restore during launch and queued blur after success', async () => {
    const f = fixture(), search = f.attach(), pending = deferred();
    const task = f.invoke({ sender: search.webContents }, () => pending.promise);
    search.emit('blur'); assert.equal(f.context.restoreCount, 0); assert(!search.destroyed);
    pending.resolve({ success: true }); await task;
    assert(!search.visible); assert.equal(search.hides, 1);
    search.emit('blur'); assert.equal(f.context.restoreCount, 0); assert(!search.destroyed);
});

for (const type of ['false-result', 'throw']) test(`Mac ${type} keeps failed-launch search visible and focusable`, async () => {
    const f = fixture(), search = f.attach();
    const action = async () => { search.emit('blur'); if (type === 'throw') throw new Error('fixture failure'); return { success: false, error: 'fixture failure' }; };
    if (type === 'throw') await assert.rejects(f.invoke({ sender: search.webContents }, action), /fixture failure/);
    else assert.equal((await f.invoke({ sender: search.webContents }, action)).success, false);
    assert(search.visible && !search.destroyed); assert.equal(search.focuses, 1); assert.equal(f.context.restoreCount, 0);
    search.emit('blur'); assert(search.destroyed); assert.equal(f.context.restoreCount, 1, 'Failure releases the launch guard');
});

test('Mac handoff immediately restores/shows/focuses its explicit target and preserves hidden entries', async () => {
    const f = fixture(), search = f.attach();
    const target = { minimized: true, visible: false, restores: 0, shows: 0, focuses: 0,
        isDestroyed() { return false; }, isMinimized() { return this.minimized; }, isVisible() { return this.visible; },
        restore() { this.minimized = false; this.restores++; }, show() { this.visible = true; this.shows++; }, focus() { this.focuses++; } };
    await f.invoke({ sender: search.webContents }, async () => ({ success: true }), () => target);
    assert.equal(target.restores, 1); assert.equal(target.shows, 1); assert.equal(target.focuses, 1); assert(!search.visible);
    const hiddenSource = f.attach();
    await f.invoke({ sender: hiddenSource.webContents }, async () => ({ success: true }), () => null);
    assert.equal(target.focuses, 1, 'hidden feature has no focus target'); assert(!hiddenSource.visible);
});

test('Windows bypass does not even resolve a target window', async () => {
    const f = fixture(source, 'win32'), search = f.attach(); let lookups = 0;
    await f.invoke({ sender: search.webContents }, async () => ({ success: true }), () => { lookups++; return null; });
    assert.equal(lookups, 0); assert(search.visible); assert.equal(search.hides, 0);
});

test('ordinary Mac user blur still restores and closes; pinned/insertion states still suppress it', () => {
    for (const mode of ['ordinary', 'pinned', 'inserting']) {
        const f = fixture(), search = f.attach();
        if (mode === 'pinned') f.context.isPinned = true;
        if (mode === 'inserting') f.context.macTextInsertion.isInserting = true;
        search.emit('blur'); assert.equal(f.context.restoreCount, mode === 'ordinary' ? 1 : 0); assert.equal(search.destroyed, mode === 'ordinary');
    }
});

test('non-search sender does not acquire a search handoff', async () => {
    const f = fixture(), search = f.attach();
    await f.invoke({ sender: {} }, async () => { search.emit('blur'); return { success: true }; });
    assert(search.destroyed); assert.equal(f.context.restoreCount, 1);
});

test('Windows preserves prior blur semantics, including hidden blur', async () => {
    for (const hidden of [false, true]) {
        const f = fixture(source, 'win32'), search = f.attach(); search.visible = !hidden;
        await f.invoke({ sender: search.webContents }, async () => { search.emit('blur'); return { success: true }; });
        assert(search.destroyed); assert.equal(f.context.restoreCount, 1); assert.equal(search.hides, 0);
    }
});

test('old search-window completion and queued close cannot affect replacement window', async () => {
    const f = fixture(), old = f.attach(), pending = deferred();
    const task = f.invoke({ sender: old.webContents }, () => pending.promise);
    old.close(); const current = f.attach();
    pending.resolve({ success: true }); await task; old.emit('closed'); old.emit('blur');
    assert.equal(f.context.searchWindow, current); assert(current.visible && !current.destroyed); assert.equal(current.hides, 0); assert.equal(f.context.restoreCount, 0);
});

test('concurrent requests retain newest token and stale completion does not hide or release it', async () => {
    const f = fixture(), search = f.attach(), a = deferred(), b = deferred();
    const first = f.invoke({ sender: search.webContents }, () => a.promise);
    const second = f.invoke({ sender: search.webContents }, () => b.promise);
    a.resolve({ success: true }); await first; assert(search.visible); search.emit('blur'); assert.equal(f.context.restoreCount, 0);
    b.resolve({ success: true }); await second; assert.equal(search.hides, 1); search.emit('blur'); assert.equal(f.context.restoreCount, 0);
});

test('real search Enter and PluginManager integration uses an isolated hidden Electron process', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanrenjz-search-focus-'));
    const env = { ...process.env, SANRENJZ_FOCUS_ROOT: root, SANRENJZ_FOCUS_MAIN: mainPath };
    delete env.ELECTRON_RUN_AS_NODE;
    const output = path.resolve(__dirname, '../dist/search-plugin-focus-validation');
    fs.mkdirSync(output, { recursive: true });
    try {
        const result = spawnSync(require('electron'), [path.join(__dirname, 'search-plugin-focus-electron.cjs')], { env, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
        fs.writeFileSync(path.join(output, 'console.log'), (result.stdout || '') + (result.stderr || ''));
        if (fs.existsSync(path.join(root, 'result.json'))) fs.copyFileSync(path.join(root, 'result.json'), path.join(output, 'result.json'));
        assert.equal(result.status, 0, (result.stdout || '').slice(-8000) + (result.stderr || '').slice(-8000) + String(result.error || ''));
    } finally {
        // Native child has returned before the parent removes its own explicit temp root.
        assert.equal(path.dirname(root), os.tmpdir()); assert(path.basename(root).startsWith('sanrenjz-search-focus-'));
        fs.rmSync(root, { recursive: true, force: true });
    }
});
