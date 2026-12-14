'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);
const { pipeline } = require('stream/promises');
const packages = require('./assistant-packages');
const target = process.platform + '-' + process.arch;
const win = process.platform === 'win32';
const suffix = win ? '.exe' : '';
const triple = (process.arch === 'arm64' ? 'aarch64' : 'x86_64') +
    ({ win32: '-pc-windows-msvc', darwin: '-apple-darwin', linux: '-unknown-linux-musl' })[process.platform];

function spec(engine, root) {
    if (!Object.hasOwn(packages, engine)) throw new Error('未知 AI 引擎');
    const pkg = packages[engine];
    const dir = path.join(root, engine + '-' + pkg.version + '-' + target);
    const bin = engine === 'codex' ? path.join('vendor', triple, 'bin', 'codex' + suffix) : 'bin/opencode' + suffix;
    return { ...pkg.targets[target], version: pkg.version, dir, bin, file: path.join(dir, 'package', bin) };
}

function candidates(engine, root, env = process.env, home = os.homedir()) {
    const info = spec(engine, root);
    const dirs = [env.NPM_CONFIG_PREFIX, win && env.APPDATA && path.join(env.APPDATA, 'npm'),
        ...(env.PATH || '').split(path.delimiter), path.join(home, '.local', 'bin'), path.join(home, '.opencode', 'bin'),
        ...(!win ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] : [])];
    const paths = [env[engine.toUpperCase() + '_BIN']];
    for (const base of dirs) {
        if (!base) continue;
        const dir = base.replace(/^"|"$/g, '');
        if (!path.isAbsolute(dir)) continue;
        // 不将 .cmd 或用户输入拼接成 shell 命令。优先使用 npm 包里的原生程序。
        const modules = path.join(dir, 'node_modules');
        if (engine === 'codex') {
            for (const parent of [path.join(modules, '@openai/codex/node_modules'), modules]) {
                paths.push(path.join(parent, '@openai/codex-' + target, info.bin));
            }
        } else paths.push(path.join(modules, 'opencode-ai', info.bin));
        paths.push(path.join(dir, engine + suffix));
    }
    paths.push(info.file);
    return [...new Set(paths.filter(p => p && path.isAbsolute(p)))];
}

async function verify(engine, file) {
    const { stdout } = await execFile(file, ['--version'], { windowsHide: true, timeout: 8000, maxBuffer: 8192,
        cwd: path.dirname(file), env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: 'true' } });
    const version = stdout.trim().match(engine === 'codex' ? /^codex-cli (\d+\.\d+\.\d+[-.\w]*)$/ : /^v?(\d+\.\d+\.\d+[-.\w]*)$/);
    if (!version) throw new Error('CLI 版本检查失败');
    return version[1];
}

async function locate(engine, root) {
    const info = spec(engine, root);
    for (const file of candidates(engine, root)) {
        try {
            if (!fs.statSync(file).isFile()) continue;
            const version = await verify(engine, file);
            return { file, version, source: file === info.file ? '应用专用' : '本机' };
        } catch { /* 跳过已失效的启动器 */ }
    }
    return { version: '', available: !!info.url, installVersion: info.version, dir: info.dir };
}

async function install(engine, root, signal, progress = () => {}) {
    const info = spec(engine, root);
    if (!info.url) throw new Error('当前平台请手动安装 CLI');
    if (fs.existsSync(info.dir)) throw new Error('专用目录已存在，请检查安装状态。');
    await fs.promises.mkdir(root, { recursive: true });
    const temp = await fs.promises.mkdtemp(path.join(root, '.install-'));
    try {
        const archive = path.join(temp, 'cli.tgz');
        const response = await fetch(info.url, { signal, redirect: 'error' });
        if (!response.ok || !response.body) throw new Error('下载失败');
        const hash = crypto.createHash('sha512');
        let size = 0, last = 0;
        await pipeline(response.body, async function* (stream) {
            for await (const chunk of stream) {
                size += chunk.length;
                if (size > 350 * 1024 * 1024) throw new Error('文件超限');
                hash.update(chunk);
                if (size - last > 1048576) { progress(Math.floor(size / 1048576)); last = size; }
                yield chunk;
            }
        }, fs.createWriteStream(archive, { flags: 'wx' }), { signal });
        if (hash.digest('base64') !== info.sha512) throw new Error('校验失败');
        // 仅解包已固定哈希的官方载荷，验证可运行后才原子移入专用目录。
        const tar = win ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar';
        await execFile(tar, ['-xzf', archive], { cwd: temp, windowsHide: true, timeout: 90000, signal });
        await fs.promises.unlink(archive);
        const file = path.join(temp, 'package', info.bin);
        if (!fs.lstatSync(file).isFile() || await verify(engine, file) !== info.version) throw new Error('程序版本不符');
        signal?.throwIfAborted();
        await fs.promises.rename(temp, info.dir);
        return { file: info.file, version: info.version, source: '应用专用' };
    } catch {
        throw new Error(signal?.aborted ? '安装已取消' : '安装未完成，请检查网络、磁盘空间及系统 tar，或手动安装后刷新。');
    } finally {
        await fs.promises.rm(temp, { force:true, recursive:true, maxRetries:3 }).catch(()=>{});
    }
}
module.exports = { locate, install, spec, candidates };
