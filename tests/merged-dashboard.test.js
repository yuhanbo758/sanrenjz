const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { checkFiles, fileOptions, handleFiles } = require('../app/file-actions');
const { detectTextContextTypes, sceneFor, calculateText, compactJson } = require('../app/super_panel_context');

test('按整批文件推荐，拒绝目录、无效路径、超限和过期动作', async () => {
    assert.deepEqual(fileOptions(['a.PNG', 'b.pdf']).map(a => a.id), ['batch-renamer', 'file-checksum']);
    assert.equal(fileOptions(['a.TSV'])[0].id, 'csv-table');
    assert.equal(fileOptions(['a.csv', 'b.csv'])[0].id, 'batch-renamer');
    assert.deepEqual(await checkFiles([__filename, __filename]), [__filename]);
    for (const input of [[], ['a.png'], [__dirname], ['\\\\server\\test'], [__filename + '\n'], Array(101).fill(__filename)]) {
        await assert.rejects(checkFiles(input));
    }
    const absent = { pluginDir: __dirname, getPluginList: () => [] };
    assert.deepEqual((await handleFiles(absent, [__filename])).choices, []);
    assert.equal((await handleFiles(absent, [__filename], 'merge')).success, false);
});

test('超级面板优先识别有结构的内容，避免按英文推荐翻译', () => {
    for (const [text, label, title] of [['{"type":"file"}','JSON','JSON 格式化'], ['https://example.com','网址','浏览器'],
        ['1+2','算式','计算器'], ['abc@example.com','邮箱','邮件'], ['const x = 1','代码','格式化']]) {
        const types = detectTextContextTypes(text);
        assert.deepEqual(sceneFor(types, { title }), { label, recommended: true });
        assert.equal(sceneFor(types, { title: '翻译' }).recommended, false);
    }
});

test('算式按优先级计算且拒绝不完整输入，JSON 压缩保留大整数和字符串', () => {
    assert.equal(calculateText('2 + (-3.5 * 4) / 2'), '-5');
    assert.equal(calculateText('0.1 + 0.2'), '0.3');
    for (const text of ['1/0', '1 2+3', '1+(', '2**3', '1+alert(1)', '1+', '1+'.repeat(200)]) {
        assert.equal(calculateText(text), null);
    }
    assert.equal(compactJson('{ "a": "a b", "n": 1234567890123456789 }'), '{"a":"a b","n":1234567890123456789}');
    assert.equal(compactJson('{bad}'), null);
});

test('隐藏 Electron 宿主与真实插件接收图片、PDF、表格和混合文件', () => {
    const parent = fs.realpathSync(require('os').tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'sjz-工作台-'));
    const env = { ...process.env, SJZ_DESK_TEST: root, NODE_PATH: path.resolve(__dirname, '../node_modules') };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [path.join(__dirname, 'merged-dashboard-electron.cjs')], {
        env, windowsHide: true, encoding: 'utf8', timeout: 75000, maxBuffer: 6 * 1024 * 1024
    });
    if (result.status !== null) {
        assert.equal(fs.realpathSync(root), root);
        assert.equal(path.dirname(root), parent);
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
    }
    const log = path.resolve(__dirname, '../dist/dashboard-electron.log');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, (result.stdout || '') + (result.stderr || ''));
    assert.equal(result.status, 0, '工作台验收失败，日志 ' + log + ' ' + (result.error || ''));
    assert.match(result.stdout, /DESK_OK/);
});
