const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');

const runtimeRoot = process.env.AI_PARAMETERS_RUNTIME_DIR || path.resolve(__dirname, '../app/plugin_runtime');

test('共享模型保留服务端采样默认值，仅透传明确指定的温度', async t => {
    const requests = [];
    const server = http.createServer((request, response) => {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
            const payload = JSON.parse(body);
            requests.push({ url: request.url, payload });
            const style = request.url.endsWith('/messages') ? 'anthropic'
                : request.url.endsWith('/responses') ? 'responses' : 'openai';
            // 复现仅支持默认温度的模型；意外注入采样参数必须让请求失败。
            if (payload.model === 'default-only' && Object.hasOwn(payload, 'temperature')) {
                response.writeHead(400);
                response.end('Unsupported value: temperature. Only the default (1) value is supported.');
                return;
            }
            if (payload.stream) {
                const event = style === 'anthropic' ? { type: 'content_block_delta', delta: { text: '通过' } }
                    : style === 'responses' ? { type: 'response.output_text.delta', delta: '通过' }
                    : { choices: [{ delta: { content: '通过' } }] };
                response.writeHead(200, { 'content-type': 'text/event-stream' });
                response.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
            } else {
                const data = style === 'anthropic' ? { content: [{ type: 'text', text: '通过' }] }
                    : style === 'responses' ? { output_text: '通过' }
                    : { choices: [{ message: { content: '通过' } }] };
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify(data));
            }
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        for (const style of ['openai', 'responses', 'anthropic']) {
            for (const stream of [true, false]) {
                for (const [label, parameters] of [['未指定', {}], ['空值', { temperature: null }],
                    ['显式零值', { temperature: 0 }], ['显式小数', { temperature: 0.7 }]]) {
                    await t.test(`${style} / ${stream ? '流式' : '非流式'} / ${label}`, async () => {
                        const explicit = parameters.temperature != null;
                        const modelId = explicit ? 'custom-sampling' : 'default-only';
                        const config = { schemaVersion: 1, providers: [{ id: 'fixture',
                            baseUrl: `http://127.0.0.1:${server.address().port}`,
                            models: [{ id: modelId, capabilities: ['text', 'vision'], api: style }] }],
                            selections: { text: { providerId: 'fixture', modelId } } };
                        const stored = JSON.stringify(config);
                        const ipcCalls = [];
                        const context = { module: { exports: {} }, fetch, AbortController, TextDecoder, setTimeout, clearTimeout,
                            require: name => {
                                assert.equal(name, 'electron');
                                return { ipcRenderer: { invoke: async channel => {
                                    ipcCalls.push(channel);
                                    if (channel === 'plugin-storage-get-async') return config;
                                    if (channel === 'plugin-secret-get') return { value: 'fixture-key', encryptionAvailable: true };
                                    throw new Error(`Unexpected IPC: ${channel}`);
                                } } };
                            } };
                        vm.runInNewContext(fs.readFileSync(path.join(runtimeRoot, 'ai-runtime.js'), 'utf8'), context);
                        const chunks = [];
                        const api = context.module.exports.createAiRuntime('参数回归', chunk => chunks.push(chunk.token));
                        const input = { stream, messages: [{ role: 'user', content: '测试' }], ...parameters };
                        const originalInput = JSON.stringify(input);
                        const result = await api.complete(input);
                        assert.equal(result.text, '通过');
                        assert.equal(chunks.join(''), stream ? '通过' : '');
                        const { url, payload } = requests.at(-1);
                        assert.equal(url, style === 'openai' ? '/chat/completions' : style === 'responses' ? '/responses' : '/messages');
                        assert.equal(payload.model, modelId);
                        assert.equal(payload.stream, stream);
                        assert.equal(Object.hasOwn(payload, 'temperature'), explicit);
                        if (explicit) assert.equal(payload.temperature, parameters.temperature);
                        for (const key of ['top_p', 'frequency_penalty', 'presence_penalty']) assert.equal(Object.hasOwn(payload, key), false);
                        if (style === 'anthropic') assert.equal(payload.max_tokens, 4096);
                        assert.equal(JSON.stringify(config), stored, '调用不能改写共享模型配置');
                        assert.equal(JSON.stringify(input), originalInput, '调用不能改写请求参数');
                        assert.deepEqual(ipcCalls, ['plugin-storage-get-async', 'plugin-secret-get']);
                    });
                }
            }
        }
    } finally { await new Promise(resolve => server.close(resolve)); }
});
