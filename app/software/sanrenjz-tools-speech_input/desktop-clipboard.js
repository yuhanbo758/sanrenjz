const tls = require('tls');
const net = require('net');
const crypto = require('crypto');
const timers = require('timers');

const PORT = 9530;
const MAX_BYTES = 1024 * 1024;
const IDENTITY = 'sanrenjz-clipboard-v1';
// 两端只协商带临时密钥交换的 PSK 套件，配对码参与 TLS 握手，不在网络上发送。
const TLS_OPTIONS = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: 'ECDHE-PSK-CHACHA20-POLY1305' };

function makePairingCode() {
    return crypto.randomBytes(16).toString('hex').match(/.{4}/g).join('-');
}

function createDesktopClipboard({ clipboard, onStatus, port = PORT, bindAddress = '0.0.0.0', pollMs = 350, retryMs = 2000 }) {
    let session = null;
    let status = { phase: 'off' };
    let previousText;

    function report(phase, detail = '') {
        status = { role: session?.role, host: session?.host, phase, detail };
        onStatus(status);
    }

    function baseline() {
        try { previousText = clipboard.readText(); } catch { previousText = undefined; }
    }

    function attach(current, socket) {
        if (session !== current || current.peer) return socket.destroy();
        current.peer = socket;
        current.delay = retryMs;
        socket.setTimeout(0);
        socket.setKeepAlive(true, 5000);
        socket.setNoDelay(true);
        // 只传连接建立后新复制的文字，断线期间的剪贴板不在重连时补发。
        baseline();
        let expectedSize = 0;
        socket.on('readable', () => {
            if (current.peer !== socket || current !== session) return;
            for (;;) {
                if (!expectedSize) {
                    const header = socket.read(4);
                    if (!header) break;
                    expectedSize = header.readUInt32BE();
                    if (!expectedSize || expectedSize > MAX_BYTES) return socket.destroy();
                }
                const bytes = socket.read(expectedSize);
                if (!bytes) break;
                expectedSize = 0;
                const text = bytes.toString('utf8');
                try {
                    if (text !== clipboard.readText()) clipboard.writeText(text);
                    previousText = text;
                } catch { report('connected', '系统剪贴板暂时不可写'); }
            }
        });
        current.poll = timers.setInterval(() => {
            if (socket.destroyed || socket.writableLength) return;
            try {
                const text = clipboard.readText();
                if (text === previousText) return;
                const hadBaseline = previousText !== undefined;
                previousText = text;
                if (!hadBaseline || !text) return;
                const size = Buffer.byteLength(text);
                if (size > MAX_BYTES) return report('connected', '本次复制超过 1 MiB，已跳过');
                const frame = Buffer.allocUnsafe(4 + size);
                frame.writeUInt32BE(size);
                frame.write(text, 4);
                socket.write(frame);
            } catch { report('connected', '系统剪贴板暂时不可用'); }
        }, pollMs);
        report('connected', socket.remoteAddress);
    }

    function watch(current, socket) {
        socket.on('error', () => {}); // close 统一更新状态和重连，旧会话不能影响新会话。
        socket.once('close', () => {
            if (session !== current) return;
            if (current.peer === socket) {
                current.peer = null;
                timers.clearInterval(current.poll);
            }
            if (current.role === 'listen') {
                if (!current.peer) report('waiting');
                return;
            }
            report('retrying', '请核对地址、配对码和对方的等待状态，或检查防火墙');
            current.retry = timers.setTimeout(() => connect(current), current.delay);
            current.delay = Math.min(current.delay * 2, 15000);
        });
    }

    function connect(current) {
        if (session !== current) return;
        report('connecting');
        const socket = tls.connect({
            ...TLS_OPTIONS, host: current.host, port,
            // PSK 双向认证没有 X.509 证书；上面的唯一密码套件禁止回落到证书或匿名连接。
            rejectUnauthorized: false,
            pskCallback: () => ({ identity: IDENTITY, psk: current.key })
        });
        current.dial = socket;
        socket.setTimeout(6000, () => socket.destroy());
        watch(current, socket);
        socket.once('secureConnect', () => attach(current, socket));
    }

    function stop() {
        const current = session;
        session = null;
        if (current) {
            timers.clearInterval(current.poll);
            timers.clearTimeout(current.retry);
            current.dial?.destroy();
            current.peer?.destroy();
            current.server?.close();
            for (const socket of current.pending) socket.destroy();
            current.key.fill(0);
        }
        report('off');
    }

    async function start({ role, host = '', code }) {
        const secret = String(code || '').replace(/[\s-]/g, '');
        if (!/^[a-fA-F0-9]{32}$/.test(secret)) throw new Error('请输入等待端显示的完整配对码');
        if (role !== 'listen' && (role !== 'connect' || !net.isIPv4(host))) throw new Error('请输入对方电脑的 IPv4 地址');
        if (session) throw new Error('请先停止当前电脑互联');
        const current = { role, host, key: Buffer.from(secret, 'hex'), delay: retryMs, pending: new Set() };
        session = current;
        try {
            if (role === 'connect') {
                connect(current);
                return;
            }
            const server = tls.createServer({
                ...TLS_OPTIONS, handshakeTimeout: 6000,
                pskCallback: (_, identity) => identity === IDENTITY ? current.key : null
            }, socket => {
                if (session !== current || current.peer) return socket.destroy();
                watch(current, socket);
                attach(current, socket);
            });
            current.server = server;
            server.maxConnections = 8;
            server.on('connection', socket => {
                current.pending.add(socket);
                socket.once('close', () => current.pending.delete(socket));
            });
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, bindAddress, () => { server.removeListener('error', reject); resolve(); });
            });
            server.on('error', () => { if (session === current) { stop(); report('error', '监听中断，请重新启动'); } });
            if (session === current) report('waiting');
        } catch (error) {
            if (session === current) stop();
            throw error;
        }
    }

    return { start, stop, baseline, getStatus: () => status };
}

module.exports = { createDesktopClipboard, makePairingCode, PORT };
