'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createToolProviderManager, readDescriptor } = require('../app/software/sanrenjz.tools-ai/tool-provider-client.cjs');
const { historySnapshot } = require('../app/software/sanrenjz.tools-ai/tool-provider-ui');
const { createToolConversationStore } = require('../app/software/sanrenjz.tools-ai/tool-conversation-store.cjs');

async function fixture(t, source, tools = {}) {
    const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sanrenjz-tool-provider-'));
    const root = path.join(temp, 'plugins');
    const directory = path.join(root, 'fixture-tools');
    await fs.promises.mkdir(directory, { recursive: true });
    const manifest = { pluginName: '测试工具', features: [{ code: 'tool-session', startHidden: true }], assistantTools: {
        protocolVersion: 1, client: 'client.cjs', startFeature: 'tool-session', capabilities: ['fixture'], ...tools
    } };
    await fs.promises.writeFile(path.join(directory, 'plugin.json'), JSON.stringify(manifest));
    await fs.promises.writeFile(path.join(directory, 'client.cjs'), source || 'exports.createClient=()=>({execute:async()=>({text:"ok"}),dispose(){}});');
    t.after(async () => {
        const target = path.resolve(temp);
        assert.ok(target.startsWith(path.resolve(os.tmpdir()) + path.sep));
        assert.ok(path.basename(target).startsWith('sanrenjz-tool-provider-'));
        await fs.promises.rm(target, { recursive: true, force: true });
    });
    return { root, directory, temp, manifest };
}

function managerFor(f, extra = {}) {
    return createToolProviderManager({ pluginRoot: f.root, invoke: async channel => channel === 'get-plugin-data-directory' ? f.temp : { success: true }, complete: async () => ({ text: 'model' }), ...extra });
}

test('metadata discovery does not execute client code; optional descriptor remains optional', async t => {
    const f = await fixture(t, 'throw new Error("client code ran");');
    const manager = managerFor(f);
    const metadata = await manager.describe('fixture-tools');
    assert.equal(metadata.name, '测试工具');
    assert.deepEqual(metadata.capabilities, ['fixture']);
    assert.equal(metadata.clientPath, undefined);
    delete f.manifest.assistantTools;
    await fs.promises.writeFile(path.join(f.directory, 'plugin.json'), JSON.stringify(f.manifest));
    assert.equal(await manager.describe('fixture-tools'), null);
    await manager.dispose();
});

test('manifest version and relative paths are validated before loading', async t => {
    const f = await fixture(t);
    await assert.rejects(readDescriptor(f.root, '../fixture-tools'), { code: 'invalid_plugin' });
    await assert.rejects(readDescriptor(f.root, 'absent'), { code: 'plugin_missing' });
    for (const [change, code] of [
        [{ protocolVersion: 2 }, 'protocol_mismatch'],
        [{ client: '../outside.cjs' }, 'unsafe_client_path'],
        [{ client: path.resolve(f.temp, 'outside.cjs') }, 'unsafe_client_path'],
        [{ client: 'nested\\outside.cjs' }, 'unsafe_client_path'],
        [{ startFeature: 'missing' }, 'invalid_start_feature']
    ]) {
        const manifest = { ...f.manifest, assistantTools: { ...f.manifest.assistantTools, ...change } };
        await fs.promises.writeFile(path.join(f.directory, 'plugin.json'), JSON.stringify(manifest));
        await assert.rejects(readDescriptor(f.root, 'fixture-tools'), { code });
    }
});

test('junctions cannot escape the actual plugin installation root', async t => {
    const f = await fixture(t);
    const outside = path.join(f.temp, 'external');
    await fs.promises.mkdir(outside);
    await fs.promises.writeFile(path.join(outside, 'plugin.json'), JSON.stringify(f.manifest));
    await fs.promises.writeFile(path.join(outside, 'client.cjs'), 'exports.createClient=()=>{}');
    const junction = path.join(f.root, 'linked-tools');
    await fs.promises.symlink(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(readDescriptor(f.root, 'linked-tools'), { code: 'unsafe_plugin_path' });
});

test('tool result context stays private; confirmation is session-bound and consumed once', async t => {
    const f = await fixture(t, `
        exports.sent=[];
        exports.createClient=ctx=>({
          execute:async({context})=>({text:'草稿已准备',draft:{from:'sender@example.test',to:'recipient@example.test',subject:'test',text:'正文'},context:{step:(context?.step||0)+1},confirmation:{confirmationId:'private-confirmation',expiresAt:new Date(Date.now()+60000).toISOString()}}),
          confirm:async({confirmationId})=>{exports.sent.push(confirmationId);return{text:'服务器已接受'}},
          dispose(){}
        });
    `);
    const manager = managerFor(f);
    t.after(() => manager.dispose());
    const first = await manager.execute({ sessionId: 'chat-a', folder: 'fixture-tools', text: 'prepare' });
    assert.equal(first.context, undefined);
    assert.notEqual(first.confirmation.confirmationId, 'private-confirmation');
    await assert.rejects(manager.confirm({ sessionId: 'chat-b', confirmationId: first.confirmation.confirmationId }), { code: 'confirmation_denied' });
    assert.deepEqual(require(path.join(f.directory, 'client.cjs')).sent, []);
    await manager.confirm({ sessionId: 'chat-a', confirmationId: first.confirmation.confirmationId });
    assert.deepEqual(require(path.join(f.directory, 'client.cjs')).sent, ['private-confirmation']);
    await assert.rejects(manager.confirm({ sessionId: 'chat-a', confirmationId: first.confirmation.confirmationId }), { code: 'confirmation_expired' });
    const second = await manager.execute({ sessionId: 'chat-a', folder: 'fixture-tools', text: 'prepare again' });
    await manager.execute({ sessionId: 'chat-a', folder: 'fixture-tools', text: 'change draft' });
    await assert.rejects(manager.confirm({ sessionId: 'chat-a', confirmationId: second.confirmation.confirmationId }), { code: 'confirmation_expired' });
    assert.equal(historySnapshot(first).confirmation, undefined);
});

test('explicit owner startup uses manifest feature; forbidden IPC cannot be invoked', async t => {
    const f = await fixture(t, `exports.createClient=ctx=>({execute:async({text})=>{if(text==='denied')await ctx.invoke('execute-system-command','bad');else await ctx.startOwner();return{text:'ok'}},dispose(){}});`);
    const calls = [];
    const manager = managerFor(f, { invoke: async (channel, ...args) => { calls.push({ channel, args }); return channel === 'get-plugin-data-directory' ? f.temp : { success: true }; } });
    t.after(() => manager.dispose());
    await manager.execute({ sessionId: 'chat', folder: 'fixture-tools', text: 'start' });
    const payload = calls.find(call => call.channel === 'execute-super-panel-action').args[0];
    assert.equal(payload.action.feature.code, 'tool-session');
    assert.equal(payload.action.feature.args.autoRun, false);
    assert.equal(payload.action.pluginPath, await fs.promises.realpath(f.directory));
    await assert.rejects(manager.execute({ sessionId: 'chat', folder: 'fixture-tools', text: 'denied' }), { code: 'channel_denied' });
    assert.ok(!calls.some(call => call.channel === 'execute-system-command'));
});

test('cancel and disposal abort the current task and prevent stale confirmations', async t => {
    const f = await fixture(t, `exports.closed=0;exports.createClient=ctx=>({execute:({signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true})),dispose(){exports.closed++}});`);
    const manager = managerFor(f);
    const task = manager.execute({ sessionId: 'chat', folder: 'fixture-tools', text: 'wait', requestId: 'request-1' });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(manager.cancel('request-1'), true);
    await assert.rejects(task, /取消|cancelled/);
    const task2 = manager.execute({ sessionId: 'chat', folder: 'fixture-tools', text: 'wait', requestId: 'request-2' });
    await new Promise(resolve => setTimeout(resolve, 10));
    const rejection = assert.rejects(task2, /取消|cancelled|关闭/);
    await manager.dispose('chat');
    await rejection;
    assert.equal(require(path.join(f.directory, 'client.cjs')).closed, 1);
    await manager.dispose();
});

test('model completion uses the shared transport and request cancellation', async t => {
    const f = await fixture(t, `exports.createClient=ctx=>({execute:async()=>ctx.complete({messages:[{role:'user',content:'quoted data'}]}),dispose(){}});`);
    let request;
    let finish;
    const cancelled = [];
    const manager = managerFor(f, { complete: payload => { request = payload; return new Promise(resolve => { finish = resolve; }); }, cancelComplete: id => cancelled.push(id) });
    const task = manager.execute({ sessionId: 'chat', folder: 'fixture-tools', text: 'model', requestId: 'model-task' });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(request.capability, 'text');
    assert.equal(request.stream, false);
    manager.cancel('model-task');
    await assert.rejects(task, { code: 'cancelled' });
    assert.deepEqual(cancelled, [request.requestId]);
    finish({ text: 'late result' });
    await manager.dispose();
});

test('tool histories persist independently and never save confirmation capabilities', async t => {
    const f = await fixture(t);
    const store = createToolConversationStore(async () => f.temp);
    await Promise.all([1, 2].map(index => store.save({ id: `chat-${index}`, messages: [{ role: 'assistant', content: '私密摘要', toolResult: { text: 'summary', context: { secret: 'not stored' }, confirmation: { confirmationId: 'never save' } } }] })));
    const records = await store.list();
    assert.equal(records.length, 2);
    assert.ok(records.every(item => item.toolConversation));
    assert.ok(!JSON.stringify(records).includes('never save'));
    assert.ok(!JSON.stringify(records).includes('not stored'));
    const target = path.join(f.temp, 'assistant-tool-conversations', 'conversations.json');
    await fs.promises.writeFile(target, '{damaged');
    await assert.rejects(store.save({ id: 'new', messages: [] }));
    assert.equal(await fs.promises.readFile(target, 'utf8'), '{damaged');
});
