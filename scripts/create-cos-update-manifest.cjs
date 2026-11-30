'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseVersion, installerName, COS_BASE_URL } = require('../app/release-updates');

const REPOSITORY = 'yuhanbo758/sanrenjz';
const TARGETS = [['win32', 'x64'], ['darwin', 'x64'], ['darwin', 'arm64'], ['linux', 'x64']];

async function createManifest(release, assetFiles) {
    const version = typeof release?.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '';
    parseVersion(version, true);
    if (release.tag_name !== `v${version}` || release.draft !== false || release.prerelease !== false ||
        release.html_url !== `https://github.com/${REPOSITORY}/releases/tag/v${version}` || !Number.isFinite(Date.parse(release.published_at))) {
        throw new Error('必须使用本仓库已公开的正式 Release API 信息');
    }
    if (!Array.isArray(assetFiles) || !assetFiles.length) throw new Error('必须明确指定已下载的安装包，不默认包含其他平台');
    const assets = [];
    for (const file of assetFiles) {
        const name = path.basename(file);
        const target = TARGETS.find(([platform, arch]) => installerName(version, platform, arch) === name);
        const matches = (release.assets || []).filter(asset => asset.name === name && asset.state === 'uploaded');
        if (!target || assets.some(asset => asset.name === name) || matches.length !== 1) throw new Error('安装包平台、版本或 Release 资产不唯一');
        const upstream = matches[0];
        if (upstream.browser_download_url !== `https://github.com/${REPOSITORY}/releases/download/v${version}/${name}` ||
            !/^sha256:[a-f0-9]{64}$/i.test(upstream.digest)) throw new Error('正式资产缺少有效的官方地址或上游 SHA256 摘要');
        const before = fs.lstatSync(file);
        if (!before.isFile() || before.isSymbolicLink() || before.size <= 0 || before.size !== upstream.size) throw new Error('本地安装包类型或大小不符');
        const hash = crypto.createHash('sha256');
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
        const sha256 = hash.digest('hex');
        const after = fs.lstatSync(file);
        if (sha256 !== upstream.digest.slice(7).toLowerCase() || !after.isFile() || after.isSymbolicLink() || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('本地安装包摘要不符或校验期间发生变化');
        // 清单只包含本次实际核验的包，上传端仍须先验证远端包，再最后切换此入口。
        assets.push({ platform: target[0], arch: target[1], name, size: before.size, sha256, url: `${COS_BASE_URL}${name}` });
    }
    return { schemaVersion: 1, repository: REPOSITORY, version, draft: false, prerelease: false,
        releaseUrl: release.html_url, publishedAt: release.published_at, assets };
}

async function main(args) {
    let releaseFile, output;
    const files = [];
    for (let i = 0; i < args.length; i++) {
        const value = args[++i];
        if (!value) throw new Error('参数缺少值');
        if (args[i - 1] === '--release-json') releaseFile = value;
        else if (args[i - 1] === '--asset') files.push(value);
        else if (args[i - 1] === '--output') output = value;
        else throw new Error('只支持 --release-json、--asset、--output');
    }
    if (!releaseFile) throw new Error('必须指定 --release-json');
    const manifest = await createManifest(JSON.parse(fs.readFileSync(releaseFile, 'utf8')), files);
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    if (output) fs.writeFileSync(output, text, { encoding: 'utf8', flag: 'wx' });
    else process.stdout.write(text);
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { createManifest };
