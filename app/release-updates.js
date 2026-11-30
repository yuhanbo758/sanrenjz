'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPOSITORY = 'yuhanbo758/sanrenjz';
const GITHUB_RELEASES_URL = `https://github.com/${REPOSITORY}/releases/latest`;
const API_URL = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const COS_BASE_URL = 'https://xz.sanrenjz.com/Download/sanrenjz/';
const COS_MANIFEST_URL = `${COS_BASE_URL}latest.json`;
const DOWNLOAD_HOSTS = new Set(['github.com', 'api.github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);

function parseVersion(value, stableOnly = false) {
    const number = '(?:0|[1-9][0-9]*)';
    const identifier = `(?:${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
    const match = typeof value === 'string' && new RegExp(`^(${number})\\.(${number})\\.(${number})(?:-(${identifier}(?:\\.${identifier})*))?$`).exec(value);
    if (!match || match[0] !== value || (stableOnly && match[4])) throw new Error('更新版本号无效，请前往官方 Releases 查看');
    return { numbers: match.slice(1, 4).map(BigInt), prerelease: Boolean(match[4]) };
}

function newerThanStable(version, currentVersion) {
    const incoming = parseVersion(version, true), current = parseVersion(currentVersion);
    for (let index = 0; index < 3; index++) {
        if (incoming.numbers[index] !== current.numbers[index]) return incoming.numbers[index] > current.numbers[index];
    }
    return current.prerelease;
}

function installerName(version, platform, arch) {
    parseVersion(version, true);
    if (platform === 'win32' && arch === 'x64') return `sanrenjz-${version}-win-x64.exe`;
    if (platform === 'darwin' && ['x64', 'arm64'].includes(arch)) return `sanrenjz-${version}-mac-${arch}.dmg`;
    if (platform === 'linux' && arch === 'x64') return `sanrenjz-${version}-linux-x64.AppImage`;
    throw new Error('当前平台或架构暂无对应更新包，请前往官方 Releases 查看');
}

function assetUrl(asset, tag) {
    const expected = `https://github.com/${REPOSITORY}/releases/download/${tag}/${asset.name}`;
    if (asset.browser_download_url !== expected) throw new Error('更新包来源不符合官方仓库，请重新检查更新');
    return expected;
}

function trustedRedirect(value, source = 'github') {
    let url;
    try { url = new URL(value); } catch (_) { throw new Error('更新下载地址无效'); }
    const validHost = source === 'cos'
        ? url.origin === new URL(COS_BASE_URL).origin && /^\/Download\/sanrenjz\/(?:latest\.json|sanrenjz-\d+\.\d+\.\d+-(?:win-x64\.exe|mac-(?:x64|arm64)\.dmg|linux-x64\.AppImage))$/.test(url.pathname) && !url.search && !url.hash
        : DOWNLOAD_HOSTS.has(url.hostname);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !validHost) {
        throw new Error('更新下载被重定向到非官方地址，已停止');
    }
    return url.toString();
}

function networkError(error, source = 'github') {
    if (error?.updateMessage) return error;
    const code = String(error?.code || error?.message || '');
    const label = source === 'cos' ? 'COS 会员更新源' : 'GitHub';
    const result = new Error(/NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(code)
        ? `无法解析 ${label} 地址，请检查网络或代理后重试`
        : /TIMED_OUT|ETIMEDOUT|timeout/i.test(code)
            ? `连接 ${label} 超时，请检查网络或代理后重试`
            : `连接 ${label} 失败，请检查网络或代理后重试`);
    result.updateMessage = true;
    return result;
}

function updateError(message) { const error = new Error(message); error.updateMessage = true; return error; }

function operationError(error) {
    if (error?.updateMessage) return error;
    if (['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) return updateError('更新目录不可写，请检查目录权限后重试');
    if (error?.code === 'ENOSPC') return updateError('磁盘空间不足，请释放空间后重新下载');
    if (['ENOENT', 'ENOTDIR', 'EISDIR', 'EEXIST'].includes(error?.code)) return updateError('更新文件或目录无法访问，请检查更新目录后重试');
    return updateError('更新操作失败，请检查网络、磁盘空间和更新目录权限后重试');
}

class ReleaseUpdates {
    constructor({ currentVersion, platform = process.platform, arch = process.arch, updatesDir, request, memberRequest, getMemberAccess = async () => false, readMemberToken = () => '', emit = () => {}, timeoutMs = 30000, downloadTimeoutMs = 20 * 60 * 1000 }) {
        parseVersion(currentVersion);
        if (typeof request !== 'function' || !updatesDir) throw new Error('更新服务未正确初始化');
        this.currentVersion = currentVersion;
        this.platform = platform;
        this.arch = arch;
        this.updatesDir = path.resolve(updatesDir);
        this.request = request;
        this.memberRequest = memberRequest;
        this.getMemberAccess = getMemberAccess;
        this.readMemberToken = readMemberToken;
        this.emit = emit;
        this.timeoutMs = timeoutMs;
        this.downloadTimeoutMs = downloadTimeoutMs;
        this.candidate = null;
        this.fallbackCandidate = null;
        this.source = 'github';
        this.downloaded = null;
        this.busy = false;
        this.cancelled = false;
        this.cancelRequest = null;
    }

    event(type, payload = {}) {
        try { this.emit({ type, source: this.source, ...payload }); } catch (_) { /* 界面关闭不应破坏下载清理。 */ }
    }

    async operation(callback) {
        if (this.busy) throw updateError('更新操作正在进行，请稍候');
        this.busy = true;
        this.cancelled = false;
        try { return await callback(); }
        catch (error) {
            const safeError = operationError(error);
            this.event(safeError.cancelled ? 'cancelled' : 'error', { message: safeError.message });
            throw safeError;
        } finally { this.busy = false; this.cancelRequest = null; }
    }

    cancel() {
        if (!this.busy) return;
        // 取消属于整个操作，网络结束后的异步校验阶段也不能再提交安装包。
        this.cancelled = true;
        if (this.cancelRequest) this.cancelRequest();
    }

    assertNotCancelled() {
        if (!this.cancelled) return;
        const error = updateError('已取消更新操作');
        error.cancelled = true;
        throw error;
    }

    async receive(url, options = {}, redirects = 0) {
        this.assertNotCancelled();
        if (redirects > 5) throw updateError('更新下载重定向次数过多');
        const source = options.source || 'github';
        trustedRedirect(url, source);
        const result = await this.receiveOnce(url, options);
        this.assertNotCancelled();
        // 只有 COS 明确返回未登录时才读取旧令牌；不会传到 GitHub 或其他域名。
        if (result.unauthorized) {
            const token = !options.memberToken && String(this.readMemberToken() || '').trim();
            if (token) return this.receive(url, { ...options, memberToken: token }, redirects);
            throw updateError('COS 会员登录已失效，请重新登录或使用 GitHub 更新');
        }
        if (result.redirect) return this.receive(trustedRedirect(new URL(result.redirect, url).toString(), source), options, redirects + 1);
        return result;
    }

    receiveOnce(url, { file, maxBytes = 2 * 1024 * 1024, expectedBytes, onProgress, source = 'github', memberToken = '' } = {}) {
        return new Promise((resolve, reject) => {
            let request, response, output, settled = false, received = 0, timer, deadline;
            const chunks = [];
            const cleanup = () => { clearTimeout(timer); clearTimeout(deadline); if (this.cancelRequest === cancel) this.cancelRequest = null; };
            const finish = (error, value) => {
                if (settled) return;
                settled = true; cleanup();
                if (error) {
                    try { request?.abort(); } catch (_) { }
                    if (output) {
                        output.once('close', () => { try { fs.unlinkSync(file); } catch (_) { } reject(error); });
                        output.destroy();
                    } else reject(error);
                } else resolve(value);
            };
            const cancel = () => { const error = updateError('已取消更新操作'); error.cancelled = true; finish(error); };
            const touch = () => { clearTimeout(timer); timer = setTimeout(() => finish(networkError({ code: 'ETIMEDOUT' }, source)), this.timeoutMs); };
            this.cancelRequest = cancel;
            try {
                // 两种来源分开请求；只有受限的 COS 路径使用商店 Session。
                const factory = source === 'cos' ? this.memberRequest : this.request;
                if (typeof factory !== 'function') throw updateError('COS 会员更新请求未配置');
                request = factory({ method: 'GET', url, redirect: 'manual', useSessionCookies: source === 'cos', credentials: source === 'cos' ? 'include' : 'omit' });
                request.setHeader('Accept', file ? 'application/octet-stream' : source === 'cos' ? 'application/json' : 'application/vnd.github+json');
                if (source === 'cos' && memberToken) request.setHeader('Authorization', `Bearer ${memberToken}`);
                request.setHeader('User-Agent', 'sanrenjz-updater');
                request.setHeader('Cache-Control', 'no-cache');
                request.on('error', error => finish(networkError(error, source)));
                request.on('abort', () => { if (!settled) finish(updateError('更新请求已中止')); });
                request.on('redirect', (_code, _method, location) => {
                    if (settled) return;
                    try { trustedRedirect(new URL(location, url).toString(), source); }
                    catch (error) { finish(updateError(error.message)); return; }
                    finish(null, { redirect: location });
                    try { request.abort(); } catch (_) { }
                });
                request.on('response', incoming => {
                    response = incoming;
                    const status = Number(response.statusCode);
                    const location = response.headers?.location;
                    if ([301, 302, 303, 307, 308].includes(status) && location) {
                        finish(null, { redirect: Array.isArray(location) ? location[0] : location });
                        response.resume?.(); return;
                    }
                    if (status !== 200) {
                        if (source === 'cos' && status === 401) finish(null, { unauthorized: true });
                        else finish(updateError(source === 'cos' ? `COS 会员更新源请求失败（HTTP ${status}），请稍后重试或使用 GitHub` : status === 403 || status === 429 ? 'GitHub 请求频率受限，请稍后重试' : status === 404 ? '官方仓库暂未提供可用正式版，请稍后重试' : `GitHub 请求失败（HTTP ${status}），请稍后重试`));
                        response.resume?.(); return;
                    }
                    if (file) {
                        try { output = fs.createWriteStream(file, { flags: 'wx' }); }
                        catch (error) { finish(updateError('无法写入更新目录，请检查磁盘空间和目录权限')); return; }
                        output.on('error', () => finish(updateError('无法写入更新目录，请检查磁盘空间和目录权限')));
                        output.on('drain', () => response.resume?.());
                        output.on('finish', () => {
                            output.close(() => finish(null, { bytes: received }));
                        });
                    }
                    response.on('data', chunk => {
                        if (settled) return;
                        touch(); received += chunk.length;
                        if (received > (file ? expectedBytes : maxBytes)) { finish(updateError('更新文件大小不符，已停止下载')); return; }
                        if (file) {
                            if (!output.write(chunk)) response.pause?.();
                            if (onProgress) onProgress({ transferred: received, total: expectedBytes, percent: received / expectedBytes * 100 });
                        } else chunks.push(Buffer.from(chunk));
                    });
                    response.on('error', error => finish(networkError(error, source)));
                    response.on('aborted', () => finish(updateError('更新下载连接中断，请重新下载')));
                    response.on('end', () => {
                        if (settled) return;
                        if (file) {
                            if (received !== expectedBytes) finish(updateError('更新文件大小不符，请重新下载'));
                            else output.end();
                        } else finish(null, { bytes: received, data: Buffer.concat(chunks) });
                    });
                });
                touch();
                deadline = setTimeout(() => finish(updateError('更新请求超过最长等待时间，请重试')), file ? this.downloadTimeoutMs : this.timeoutMs);
                request.end();
            } catch (error) { finish(networkError(error, source)); }
        });
    }

    async githubCandidate() {
        const response = await this.receive(API_URL);
        let release;
        try { release = JSON.parse(response.data.toString('utf8')); } catch (_) { throw updateError('GitHub 返回了无效版本信息，请稍后重试'); }
        const version = typeof release.tag_name === 'string' && release.tag_name.startsWith('v') ? release.tag_name.slice(1) : '';
        try { parseVersion(version, true); } catch (_) { throw updateError('官方更新信息不是有效正式版，请前往 Releases 查看'); }
        if (release.draft !== false || release.prerelease !== false || release.html_url !== `https://github.com/${REPOSITORY}/releases/tag/v${version}`) throw updateError('官方更新来源或发布状态无效');
        const info = this.versionInfo(version, release.html_url, 'github');
        if (newerThanStable(version, this.currentVersion)) {
            let name;
            try { name = installerName(version, this.platform, this.arch); } catch (error) { throw updateError(error.message); }
            const matches = (Array.isArray(release.assets) ? release.assets : []).filter(asset => asset.name === name && asset.state === 'uploaded');
            if (matches.length !== 1 || !Number.isSafeInteger(matches[0].size) || matches[0].size <= 0) throw updateError('正式版缺少当前平台的有效安装包，请前往 Releases 查看');
            const asset = matches[0];
            let url;
            try { url = assetUrl(asset, `v${version}`); } catch (error) { throw updateError(error.message); }
            let sha256;
            if (asset.digest) {
                if (!/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) throw updateError('更新包 SHA256 信息无效，已停止');
                sha256 = asset.digest.slice(7).toLowerCase();
            } else {
                const sums = release.assets.filter(item => item.name === 'SHA256SUMS.txt' && item.state === 'uploaded');
                if (sums.length !== 1) throw updateError('正式版缺少 SHA256 校验信息，已停止');
                let sumsUrl;
                try { sumsUrl = assetUrl(sums[0], `v${version}`); } catch (error) { throw updateError(error.message); }
                const text = (await this.receive(sumsUrl, { maxBytes: 1024 * 1024 })).data.toString('utf8');
                const lines = text.split(/\r?\n/).map(line => /^([a-f0-9]{64})[ \t]+\*?(.+)$/.exec(line)).filter(match => match && match[2] === name);
                if (lines.length !== 1) throw updateError('更新包 SHA256 清单缺失或重复，已停止');
                sha256 = lines[0][1].toLowerCase();
            }
            this.assertNotCancelled();
            Object.assign(info, { assetName: name, bytes: asset.size, url, sha256 });
        }
        return info;
    }


    versionInfo(version, releaseUrl, source) {
        return { version, releaseUrl, source, platform: this.platform, arch: this.arch,
            installAction: this.platform === 'win32' ? 'install' : this.platform === 'darwin' ? 'install-macos' : 'show-folder' };
    }

    async memberAllowed() {
        try { return await this.getMemberAccess() === true; }
        catch (_) { return false; }
    }

    async cosCandidate() {
        const response = await this.receive(COS_MANIFEST_URL, { source: 'cos' });
        let manifest;
        try { manifest = JSON.parse(response.data.toString('utf8')); }
        catch (_) { throw updateError('COS 更新源返回了无效版本信息'); }
        const version = manifest?.version;
        try { parseVersion(version, true); }
        catch (_) { throw updateError('COS 更新信息不是有效正式版'); }
        if (manifest.schemaVersion !== 1 || manifest.repository !== REPOSITORY || manifest.draft !== false || manifest.prerelease !== false ||
            manifest.releaseUrl !== `https://github.com/${REPOSITORY}/releases/tag/v${version}`) throw updateError('COS 更新来源或发布状态无效');
        const name = installerName(version, this.platform, this.arch);
        const matches = (Array.isArray(manifest.assets) ? manifest.assets : []).filter(asset => asset.platform === this.platform && asset.arch === this.arch);
        if (matches.length !== 1 || matches[0].name !== name || !Number.isSafeInteger(matches[0].size) || matches[0].size <= 0 ||
            !/^[a-f0-9]{64}$/i.test(matches[0].sha256) || matches[0].url !== `${COS_BASE_URL}${name}`) throw updateError('COS 更新源缺少当前平台的有效安装包或校验信息');
        return { ...this.versionInfo(version, manifest.releaseUrl, 'cos'), assetName: name, bytes: matches[0].size,
            sha256: matches[0].sha256.toLowerCase(), url: matches[0].url };
    }

    publicInfo(candidate) {
        const { url, sha256, ...info } = candidate;
        return info;
    }

    async check() {
        return this.operation(async () => {
            this.candidate = null; this.fallbackCandidate = null; this.downloaded = null; this.source = 'github';
            this.event('checking');
            const candidates = [], failures = [];
            // 顺序请求沿用可取消的单请求生命周期；单源失败不能掩盖另一源的可用正式版。
            try { candidates.push(await this.githubCandidate()); }
            catch (error) { this.assertNotCancelled(); failures.push({ source: 'github', error }); }
            const member = await this.memberAllowed();
            this.assertNotCancelled();
            if (member) {
                try {
                    const cos = await this.cosCandidate();
                    const github = candidates.find(item => item.source === 'github' && item.version === cos.version);
                    if (github?.sha256 && (github.sha256 !== cos.sha256 || github.bytes !== cos.bytes)) throw updateError('COS 与同版本 GitHub 安装包的校验信息不一致');
                    candidates.push(cos);
                } catch (error) { this.assertNotCancelled(); failures.push({ source: 'cos', error }); }
            }
            if (!candidates.length) throw failures[0].error;
            // 先按版本选新，再在同版本中让有效会员优先使用 COS；来源绝不能覆盖版本排序。
            const selected = candidates.reduce((best, item) => newerThanStable(item.version, best.version) ||
                (item.version === best.version && item.source === 'cos') ? item : best);
            this.source = selected.source;
            const available = newerThanStable(selected.version, this.currentVersion);
            if (available) {
                this.candidate = selected;
                this.fallbackCandidate = candidates.find(item => item.source === 'github' && selected.source === 'cos' &&
                    item.version === selected.version && item.sha256 === selected.sha256 && item.bytes === selected.bytes) || null;
            }
            const info = this.publicInfo(selected);
            const notice = failures.length ? `${failures.map(item => item.source === 'cos' ? 'COS 会员更新源' : 'GitHub').join('、')}暂不可用，已使用${selected.source === 'cos' ? 'COS 会员更新源' : ' GitHub'}` : '';
            if (notice) info.notice = notice;
            this.event(available ? 'available' : 'not-available', { info });
            return { success: true, source: selected.source, available, updateInfo: info, notice };
        });
    }

    async verifyFile(file, expected) {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== expected.bytes) throw updateError('更新包已损坏或发生变化，请重新下载');
        const sha256 = await new Promise((resolve, reject) => {
            const hash = crypto.createHash('sha256'), stream = fs.createReadStream(file);
            stream.on('data', chunk => hash.update(chunk)); stream.on('error', reject);
            stream.on('end', () => resolve(hash.digest('hex')));
        });
        if (sha256 !== expected.sha256) throw updateError('更新包 SHA256 校验失败，请重新下载');
    }

    async download() {
        return this.operation(async () => {
            this.downloaded = null;
            if (!this.candidate) throw updateError('尚未发现可下载的新版本，请先检查更新');
            let candidate = this.candidate;
            let notice = '';
            const useFallback = () => {
                if (!this.fallbackCandidate) throw updateError('COS 会员更新暂不可用，且尚未验证同版本 GitHub 安装包，请重新检查更新');
                candidate = this.candidate = this.fallbackCandidate;
                this.fallbackCandidate = null;
                this.source = 'github';
                notice = 'COS 会员更新暂不可用，已切换至同版本 GitHub 安装包';
                this.event('source-changed', { info: this.publicInfo(candidate), message: notice });
            };
            if (candidate.source === 'cos' && !await this.memberAllowed()) useFallback();
            this.assertNotCancelled();
            fs.mkdirSync(this.updatesDir, { recursive: true });
            if (!fs.lstatSync(this.updatesDir).isDirectory() || fs.lstatSync(this.updatesDir).isSymbolicLink()) throw updateError('更新目录无效，请检查目录权限');
            const finalPath = path.join(this.updatesDir, candidate.assetName);
            if (fs.existsSync(finalPath) && fs.lstatSync(finalPath).isSymbolicLink()) throw updateError('更新包路径无效，请检查更新目录');
            const temporaryPath = `${finalPath}.${crypto.randomBytes(8).toString('hex')}.part`;
            try {
                this.event('download-progress', { progress: { percent: 0, transferred: 0, total: candidate.bytes } });
                const transfer = async () => {
                    await this.receive(candidate.url, { source: candidate.source, file: temporaryPath, expectedBytes: candidate.bytes, onProgress: progress => this.event('download-progress', { progress }) });
                    this.assertNotCancelled();
                    await this.verifyFile(temporaryPath, candidate);
                };
                try { await transfer(); }
                catch (error) {
                    this.assertNotCancelled();
                    if (candidate.source !== 'cos' || !this.fallbackCandidate) throw error;
                    try { fs.unlinkSync(temporaryPath); } catch (_) { }
                    useFallback();
                    await transfer();
                }
                this.assertNotCancelled();
                fs.renameSync(temporaryPath, finalPath);
                this.downloaded = { ...candidate, path: finalPath };
                const info = this.publicInfo(candidate);
                const message = (notice ? `${notice}。` : '') + (this.platform === 'win32' ? '安装包已下载并通过 SHA256 校验，点击“安装更新”继续' : this.platform === 'darwin' ? '更新包已通过 SHA256 校验，点击“安装并重启”自动完成更新' : '安装包已下载并通过 SHA256 校验，请打开下载目录完成更新');
                this.event('downloaded', { info, installAction: candidate.installAction, message });
                return { success: true, source: candidate.source, path: finalPath, mode: `manual-${candidate.source}`, installAction: candidate.installAction, updateInfo: info, message };
            } catch (error) {
                try { fs.unlinkSync(temporaryPath); } catch (_) { }
                throw error;
            }
        });
    }

    async verifyDownloaded() {
        if (this.busy) throw updateError('更新操作正在进行，请稍候');
        if (!this.downloaded) throw updateError('尚未下载有效安装包，请先下载更新');
        try {
            // 点击安装时重新核对文件，不能信任先前下载完成状态。
            await this.verifyFile(this.downloaded.path, this.downloaded);
            return { path: this.downloaded.path, version: this.downloaded.version, platform: this.platform, arch: this.arch, installAction: this.downloaded.installAction, bytes: this.downloaded.bytes, sha256: this.downloaded.sha256 };
        } catch (error) {
            this.downloaded = null;
            throw error?.updateMessage ? error : updateError('更新包不存在或无法读取，请重新下载');
        }
    }
}

module.exports = { ReleaseUpdates, GITHUB_RELEASES_URL, API_URL, COS_BASE_URL, COS_MANIFEST_URL, parseVersion, newerThanStable, installerName };
