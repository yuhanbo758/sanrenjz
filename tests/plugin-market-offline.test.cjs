const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DeviceLicenses, isLicensed, machineBinding } = require('../app/plugin-market-license');

test('会员授权离线有效，拒绝换机、改写授权和发行公钥缺失；独立 Python 使用同一授权', t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sjz-market-grant-'));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const userData = path.join(temp, 'user-data');
    const moduleDir = path.join(temp, 'sdk');
    fs.mkdirSync(moduleDir);
    const issuer = crypto.generateKeyPairSync('ed25519');
    const publicPem = issuer.publicKey.export({ type: 'spki', format: 'pem' });
    const store = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() };
    const authority = new DeviceLicenses(userData, store, { issuer: () => publicPem });
    const device = authority.identity();
    const item = { entryId: 'python:fixture/main.pyw', productId: 'product1' };
    const payload = Buffer.from(JSON.stringify({ v: 1, ...item, deviceKeyHash: device.hash, grant: 'member',
        issuedAt: new Date().toISOString() })).toString('base64url');
    const license = { payload, signature: crypto.sign(null, Buffer.from(payload), issuer.privateKey).toString('base64url') };
    authority.store(item, license, device);
    assert.equal(authority.active(item.entryId, item.productId), true);
    assert.equal(authority.active(item.entryId, 'other-product'), false);
    assert.equal(isLicensed(userData, item.entryId, { issuer: () => publicPem, binding: () => 'another-machine' }), false);
    assert.throws(() => authority.store({ ...item, entryId: 'tools:other' }, license, device), /不符/);
    assert.throws(() => authority.store(item, { ...license, payload: Buffer.from('{}').toString('base64url') }, device), /不符/);

    fs.copyFileSync(path.join(__dirname, '../app/python-support/sanrenjz_market.py'), path.join(moduleDir, 'sanrenjz_market.py'));
    const pub = path.join(moduleDir, 'market-license-public.pub');
    fs.writeFileSync(pub, publicPem);
    const env = { ...process.env, SANRENJZ_SETTINGS_FILE: path.join(userData, 'settings.json'), PYTHONDONTWRITEBYTECODE: '1',
        SANRENJZ_MARKET_PUBLIC_KEY: publicPem }; // 环境变量不能代替发行文件。
    const check = () => {
        const p = spawnSync(process.env.SANRENJZ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
            ['-c', "import sys;sys.path.insert(0,sys.argv[1]);import sanrenjz_market as m;print(m._machine()); print(m.is_licensed(sys.argv[2]))", moduleDir, item.entryId],
            { env, windowsHide: true, encoding: 'utf8' });
        assert.equal(p.status, 0, p.stderr);
        const result = p.stdout.trim().split(/\s+/);
        assert.equal(result[0], machineBinding());
        return result[1];
    };
    assert.equal(check(), 'True');
    const plugin = path.join(temp, 'python-plugins', 'fixture');
    fs.mkdirSync(plugin, { recursive: true });
    const support = path.resolve(__dirname, '../app/python-support');
    for (const helper of ['standalone_launcher.py', 'plugin_config_runtime.py']) fs.copyFileSync(path.join(support, helper), path.join(plugin, helper));
    fs.copyFileSync(path.join(moduleDir, 'sanrenjz_market.py'), path.join(plugin, 'sanrenjz_market.py'));
    fs.copyFileSync(pub, path.join(plugin, 'market-license-public.pub'));
    fs.writeFileSync(path.join(plugin, 'settings.json'), JSON.stringify({ main_file: 'main.pyw' }));
    const marker = path.join(temp, 'result');
    fs.writeFileSync(path.join(plugin, 'main.pyw'), "from pathlib import Path\nfrom sanrenjz_market import is_licensed\nPath(" +
        JSON.stringify(marker) + ").write_text(str(is_licensed('python:fixture/main.pyw')))\n");
    const python = process.env.SANRENJZ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const exe = spawnSync(python, ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    const settings = path.join(userData, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({ pythonMode: 'custom', customPythonPath: exe }));
    const independent = spawnSync(python, ['-c',
        'import sys,subprocess,pathlib;sys.path.insert(0,sys.argv[1]);from standalone_launcher import resolve_launch;' +
        'cmd,env=resolve_launch(pathlib.Path(sys.argv[1]),pathlib.Path(sys.argv[2]));sys.exit(subprocess.run(cmd,env=env,cwd=sys.argv[1]).returncode)',
        plugin, settings], { env: { ...env, SANRENJZ_PYTHON_SUPPORT_DIR: support }, windowsHide: true, encoding: 'utf8' });
    assert.equal(independent.status, 0, independent.stderr);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'True');
    fs.rmSync(pub);
    assert.equal(check(), 'False');
});
