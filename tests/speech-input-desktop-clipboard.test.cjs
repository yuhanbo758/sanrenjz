const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { setTimeout: pause } = require('node:timers/promises');
const { createDesktopClipboard, makePairingCode } = require('../app/software/sanrenjz-tools-speech_input/desktop-clipboard');

async function until(predicate) {
    const deadline = Date.now() + 6000;
    while (!predicate()) {
        assert.ok(Date.now() < deadline, '等待剪贴板或连接状态超时');
        await pause(15);
    }
}

test('两个独立剪贴板通过真实 TLS 双向传输，校验配对、重连、停用及回送抑制', async () => {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    function endpoint(initial) {
        const clip = { text: initial, writes: 0 };
        const link = createDesktopClipboard({ bindAddress: '127.0.0.1', port, pollMs: 20, retryMs: 80,
            clipboard: {
                readText: () => clip.text,
                writeText: text => { clip.text = text; clip.writes++; }
            },
            onStatus: () => {}
        });
        return { clip, link, phase: () => link.getStatus().phase };
    }

    const a = endpoint('甲机已有内容'), b = endpoint('乙机已有内容');
    const options = { host: '127.0.0.1', code: makePairingCode() };
    const startA = () => a.link.start({ ...options, role: 'listen' });
    try {
        await startA();
        await b.link.start({ ...options, role: 'connect', code: makePairingCode() });
        await until(() => b.phase() === 'retrying');
        assert.equal(a.phase(), 'waiting');
        b.link.stop();
        await b.link.start({ ...options, role: 'connect' });
        await until(() => a.phase() === 'connected' && b.phase() === 'connected');
        await pause(80);
        assert.equal(a.clip.writes + b.clip.writes, 0);
        a.clip.text = '甲机回复\n第二行 📋';
        await until(() => b.clip.text === a.clip.text);
        b.clip.text = '乙机反向 → 文字\r\n'.repeat(6000);
        await until(() => a.clip.text === b.clip.text);
        await pause(80);
        assert.deepEqual([a.clip.writes, b.clip.writes], [1, 1]);
        a.link.stop();
        await until(() => b.phase() === 'retrying');
        b.clip.text = '断线期间的内容';
        await startA();
        await until(() => a.phase() === 'connected' && b.phase() === 'connected');
        await pause(80);
        assert.notEqual(a.clip.text, b.clip.text);
        b.clip.text = '重连后复制';
        await until(() => a.clip.text === b.clip.text);
        b.link.stop();
        await until(() => a.phase() === 'waiting');
        a.clip.text = '停止后的内容';
        await pause(100);
        assert.notEqual(a.clip.text, b.clip.text);
    } finally {
        b.link.stop();
        a.link.stop();
    }
});
