'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createManifest } = require('../scripts/create-cos-update-manifest.cjs');

test('COS清单只收录指定且与上游摘要一致的正式包，拒绝错版、重复及损坏包', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanrenjz-cos-manifest-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const name = 'sanrenjz-0.2.3-win-x64.exe', file = path.join(root, name), bytes = Buffer.from('MZ fixture never execute');
    fs.writeFileSync(file, bytes);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    const release = { tag_name: 'v0.2.3', draft: false, prerelease: false, published_at: '2026-11-12T00:39:33Z',
        html_url: 'https://github.com/yuhanbo758/sanrenjz/releases/tag/v0.2.3',
        assets: [{ name, size: bytes.length, state: 'uploaded', digest: `sha256:${digest}`,
            browser_download_url: `https://github.com/yuhanbo758/sanrenjz/releases/download/v0.2.3/${name}` }] };
    const manifest = await createManifest(release, [file]);
    assert.equal(manifest.assets.length, 1); assert.equal(manifest.assets[0].platform, 'win32');
    assert.equal(manifest.assets[0].sha256, digest); assert.equal(manifest.repository, 'yuhanbo758/sanrenjz');
    assert.equal(manifest.assets[0].url, `https://xz.sanrenjz.com/Download/sanrenjz/${name}`);
    for (const changed of [{ ...release, prerelease: true }, { ...release, draft: true }, { ...release, html_url: release.html_url.replace('/sanrenjz/', '/sanrenjz-tools/') },
        { ...release, assets: [{ ...release.assets[0], digest: '' }] }, { ...release, assets: [...release.assets, ...release.assets] }]) {
        await assert.rejects(createManifest(changed, [file]));
    }
    await assert.rejects(createManifest(release, []));
    await assert.rejects(createManifest(release, [file, file]));
    fs.writeFileSync(file, Buffer.alloc(bytes.length, 1));
    await assert.rejects(createManifest(release, [file]), /摘要/);
});
