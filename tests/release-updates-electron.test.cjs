'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

test('隐藏Electron验证真实主进程、会员双源选择、下载校验与更新界面', async () => {
    const parent = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'sanrenjz-update-ui-'));
    const appData = path.join(root, 'appdata'), runId = randomUUID();
    fs.mkdirSync(appData);
    let result;
    try {
        result = await new Promise(resolve => {
            const env = { ...process.env, APPDATA: appData, SANRENJZ_UPDATE_TEST_ROOT: root, SANRENJZ_UPDATE_TEST_RUN_ID: runId };
            delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
            const child = spawn(require('electron'), [path.join(__dirname, 'release-updates-electron.cjs')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            let log = '', spawnError;
            child.stdout.on('data', chunk => { log += chunk.toString('utf8'); });
            child.stderr.on('data', chunk => { log += chunk.toString('utf8'); });
            child.once('error', error => { spawnError = error; });
            child.once('close', code => resolve({ code, log, spawnError }));
        });
    } finally {
        // 仅由父进程在原生Electron退出后清理本次分配的隔离目录。
        assert.equal(path.dirname(path.resolve(root)), parent);
        assert(path.basename(root).startsWith('sanrenjz-update-ui-') && !fs.lstatSync(root).isSymbolicLink());
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
    const output = path.resolve(__dirname, '../dist/release-update-validation');
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'electron.log'), result.log);
    assert.ifError(result.spawnError);
    assert.equal(result.code, 0, result.log.slice(-5500));
    const report = JSON.parse(fs.readFileSync(path.join(output, 'electron-report.json'), 'utf8'));
    assert.equal(report.runId, runId); assert.equal(report.completed, true); assert.equal(report.success, true);
    assert.deepEqual(report.errors, []);
});
