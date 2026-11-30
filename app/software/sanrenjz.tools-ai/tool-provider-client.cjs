'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROTOCOL_VERSION = 1;
const MAX_RESULT_BYTES = 2 * 1024 * 1024;
const MAX_PENDING = 8;
const INVOKE_CHANNELS = new Set(['plugin-secret-get', 'plugin-secret-set', 'plugin-secret-remove', 'get-plugin-data-directory']);

function fail(code, message) {
    return Object.assign(new Error(message), { code });
}

function isInside(root, target) {
    const relative = path.relative(root, target);
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function stringValue(value, limit = 1000) {
    return typeof value === 'string' ? value.slice(0, limit) : '';
}

async function readDescriptor(pluginRoot, folder) {
    if (typeof folder !== 'string' || !/^[\w.-]{1,160}$/.test(folder) || folder === '.' || folder === '..') {
        throw fail('invalid_plugin', '插件目录无效');
    }
    let root, pluginPath, manifestPath;
    try {
        root = await fs.promises.realpath(pluginRoot);
        pluginPath = await fs.promises.realpath(path.join(root, folder));
        manifestPath = await fs.promises.realpath(path.join(pluginPath, 'plugin.json'));
    } catch (_) {
        throw fail('plugin_missing', '目标插件未安装或已移除');
    }
    if (!isInside(root, pluginPath) || !isInside(pluginPath, manifestPath)) {
        throw fail('unsafe_plugin_path', '插件目录或清单不能指向安装目录之外');
    }
    const stat = await fs.promises.stat(manifestPath);
    if (!stat.isFile() || stat.size > 256 * 1024) throw fail('invalid_manifest', '插件清单无效或过大');
    let manifest, manifestSource;
    try { manifestSource = await fs.promises.readFile(manifestPath, 'utf8'); manifest = JSON.parse(manifestSource); }
    catch (_) { throw fail('invalid_manifest', '目标插件清单无法读取'); }
    const tools = manifest.assistantTools;
    if (tools == null) return null;
    if (!tools || typeof tools !== 'object' || Array.isArray(tools) || tools.protocolVersion !== PROTOCOL_VERSION) {
        throw fail('protocol_mismatch', '插件工具协议不兼容，请更新对应插件');
    }
    if (typeof tools.client !== 'string' || !tools.client || path.isAbsolute(tools.client)
        || tools.client.includes('\\') || tools.client.split('/').some(part => part === '..' || part === '.' || !part)
        || !/\.(?:c?js)$/.test(tools.client)) {
        throw fail('unsafe_client_path', '工具入口必须是插件内的 JavaScript 文件');
    }
    let clientPath;
    try { clientPath = await fs.promises.realpath(path.join(pluginPath, tools.client)); }
    catch (_) { throw fail('client_missing', '插件工具组件缺失，请重新安装对应插件'); }
    const clientStat = await fs.promises.stat(clientPath);
    if (!isInside(pluginPath, clientPath) || !clientStat.isFile()) {
        throw fail('unsafe_client_path', '工具入口不能指向插件目录之外');
    }
    const feature = (Array.isArray(manifest.features) ? manifest.features : [])
        .find(item => item && item.code === tools.startFeature);
    if (!feature || !/^[\w.-]{1,160}$/.test(tools.startFeature)) {
        throw fail('invalid_start_feature', '插件缺少有效的工具会话入口');
    }
    const revision = crypto.createHash('sha256').update(manifestSource).update(`${clientStat.mtimeMs}:${clientStat.size}`).digest('hex');
    return { folder, pluginPath, clientPath, manifest, tools, feature, revision };
}

function publicDescriptor(descriptor) {
    if (!descriptor) return null;
    return {
        folder: descriptor.folder,
        name: stringValue(descriptor.manifest.pluginName, 100),
        protocolVersion: PROTOCOL_VERSION,
        description: stringValue(descriptor.tools.description, 2000),
        capabilities: (Array.isArray(descriptor.tools.capabilities) ? descriptor.tools.capabilities : [])
            .filter(value => typeof value === 'string').map(value => value.slice(0, 100)).slice(0, 50)
    };
}

// 结果与执行上下文分开；确认能力和内部引用只保存在当前会话的内存中。
function viewResult(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw fail('invalid_result', '插件没有返回有效的工具结果');
    const encoded = JSON.stringify(result);
    if (Buffer.byteLength(encoded, 'utf8') > MAX_RESULT_BYTES) throw fail('result_too_large', '插件结果过大，请缩小查询范围');
    const copy = JSON.parse(encoded);
    delete copy.context;
    delete copy.confirmation;
    delete copy.confirmationId;
    return copy;
}

function createToolProviderManager(options) {
    const sessions = new Map();
    const pending = new Map();
    const preparing = new Map();
    const approvals = new Map();
    const pluginRoot = path.resolve(options.pluginRoot);
    const invoke = options.invoke;
    const timeoutMs = Math.min(10 * 60 * 1000, Math.max(1000, Number(options.timeoutMs) || 180000));
    let disposed = false;

    const keyOf = (sessionId, folder) => `${sessionId}\u0000${folder}`;
    const validateSession = value => {
        if (typeof value !== 'string' || !value || value.length > 200) throw fail('invalid_session', '工具会话无效');
        return value;
    };
    const assertLive = () => { if (disposed) throw fail('session_closed', '助手工具会话已关闭'); };

    async function describe(folder) {
        assertLive();
        return publicDescriptor(await readDescriptor(pluginRoot, folder));
    }

    async function getSession(sessionId, folder, signal) {
        assertLive();
        validateSession(sessionId);
        const descriptor = await readDescriptor(pluginRoot, folder);
        if (signal?.aborted) throw fail('cancelled', '工具任务已取消');
        if (!descriptor) throw fail('tools_unavailable', '目标插件没有提供聊天工具接口');
        const key = keyOf(sessionId, folder);
        let state = sessions.get(key);
        if (state) {
            if (state.descriptor.clientPath !== descriptor.clientPath || state.descriptor.revision !== descriptor.revision) {
                throw fail('plugin_changed', '插件已更新，请重新开始工具会话');
            }
            return state.ready;
        }
        if (sessions.size >= 16) throw fail('too_many_sessions', '工具会话过多，请关闭旧对话');
        state = { key, sessionId, folder, descriptor, context: null, closed: false, controllers: new Set(), client: null };
        sessions.set(key, state);
        state.ready = (async () => {
            delete require.cache[descriptor.clientPath];
            const moduleValue = require(descriptor.clientPath);
            if (typeof moduleValue.createClient !== 'function') throw fail('invalid_client', '插件工具入口缺少 createClient');
            const dataDirectory = await invoke('get-plugin-data-directory');
            if (state.closed || disposed || signal?.aborted) throw fail('session_closed', '工具会话已关闭');
            const client = await moduleValue.createClient({
                pluginPath: descriptor.pluginPath,
                manifest: descriptor.manifest,
                dataDirectory,
                invoke: (channel, ...args) => {
                    if (!INVOKE_CHANNELS.has(channel)) throw fail('channel_denied', '工具请求了未授权的宿主通道');
                    return invoke(channel, ...args);
                },
                complete: async payload => {
                    if (state.closed) throw fail('session_closed', '工具会话已关闭');
                    const controller = state.currentController;
                    if (controller?.signal.aborted) throw fail('cancelled', '工具任务已取消');
                    const requestId = `tool-${crypto.randomUUID()}`;
                    const cancel = () => options.cancelComplete?.(requestId);
                    controller?.signal.addEventListener('abort', cancel, { once: true });
                    try {
                        const result = await options.complete({ ...payload, requestId, capability: 'text', stream: false });
                        if (controller?.signal.aborted) throw fail('cancelled', '工具任务已取消');
                        return result;
                    } finally { controller?.signal.removeEventListener('abort', cancel); }
                },
                startOwner: async () => {
                    if (state.closed) throw fail('session_closed', '工具会话已关闭');
                    // 仅由客户端在探测到没有 owner 时调用，避免隐藏现有可见或钉住窗口。
                    const result = await invoke('execute-super-panel-action', {
                        action: {
                            type: 'plugin', pluginPath: descriptor.pluginPath,
                            feature: { code: descriptor.tools.startFeature, args: { autoRun: false, startHidden: true } }
                        }, clipboardText: ''
                    });
                    if (!result?.success) throw fail('owner_start_failed', result?.error || '无法启动插件工具会话');
                    return result;
                }
            });
            if (!client || typeof client.execute !== 'function' || typeof client.dispose !== 'function') {
                throw fail('invalid_client', '插件工具客户端接口不完整');
            }
            if (state.closed || disposed || signal?.aborted) {
                await client.dispose();
                throw fail('session_closed', '工具会话已关闭');
            }
            state.client = client;
            return state;
        })().catch(error => { sessions.delete(key); throw error; });
        return state.ready;
    }

    function clearApprovals(state) {
        for (const [id, approval] of approvals) if (approval.key === state.key) approvals.delete(id);
    }

    function prepareView(state, result) {
        const safe = viewResult(result);
        state.context = result.context && typeof result.context === 'object' ? result.context : state.context;
        const confirmation = result.confirmation;
        const actualId = typeof confirmation === 'string' ? confirmation : confirmation?.confirmationId;
        if (actualId && typeof actualId === 'string' && typeof state.client.confirm === 'function') {
            const id = crypto.randomUUID();
            const parsedExpiry = new Date(confirmation?.expiresAt || Date.now() + 5 * 60 * 1000).getTime();
            const expiresAt = Math.min(Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now(), Date.now() + 5 * 60 * 1000);
            approvals.set(id, { key: state.key, actualId, expiresAt });
            safe.confirmation = { confirmationId: id, expiresAt: new Date(expiresAt).toISOString() };
        }
        return safe;
    }

    async function run(state, requestId, fn) {
        assertLive();
        if (state.busy) throw fail('task_busy', '当前插件工具任务尚未完成');
        if (pending.size >= MAX_PENDING) throw fail('task_busy', '工具任务过多，请稍后重试');
        const id = stringValue(requestId, 160) || crypto.randomUUID();
        if (pending.has(id)) throw fail('duplicate_request', '工具请求标识重复');
        const controller = new AbortController();
        pending.set(id, controller);
        state.controllers.add(controller);
        state.currentController = controller;
        state.busy = true;
        let timer;
        let abortHandler;
        try {
            const abort = new Promise((_, reject) => {
                abortHandler = () => reject(fail('cancelled', '工具任务已取消或超时'));
                controller.signal.addEventListener('abort', abortHandler, { once: true });
                timer = setTimeout(() => controller.abort(), timeoutMs);
            });
            const result = await Promise.race([Promise.resolve().then(() => fn(controller.signal)), abort]);
            if (state.closed || controller.signal.aborted) throw fail('cancelled', '工具任务已取消');
            return prepareView(state, result);
        } finally {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', abortHandler);
            pending.delete(id);
            state.controllers.delete(controller);
            if (state.currentController === controller) state.currentController = null;
            state.busy = false;
        }
    }

    async function execute({ sessionId, folder, text, requestId }) {
        if (typeof text !== 'string' || !text.trim() || text.length > 50000) throw fail('invalid_task', '工具任务为空或过长');
        validateSession(sessionId);
        const id = stringValue(requestId, 160) || crypto.randomUUID();
        if (preparing.has(id) || pending.has(id)) throw fail('duplicate_request', '工具请求标识重复');
        if (preparing.size + pending.size >= MAX_PENDING) throw fail('task_busy', '工具任务过多，请稍后重试');
        const controller = new AbortController();
        preparing.set(id, { controller, sessionId });
        let timer, abortHandler;
        try {
            const abort = new Promise((_, reject) => {
                abortHandler = () => reject(fail('cancelled', '工具任务已取消或超时'));
                controller.signal.addEventListener('abort', abortHandler, { once: true });
                timer = setTimeout(() => controller.abort(), timeoutMs);
            });
            const state = await Promise.race([getSession(sessionId, folder, controller.signal), abort]);
            if (controller.signal.aborted) throw fail('cancelled', '工具任务已取消');
            preparing.delete(id);
            clearApprovals(state);
            return await run(state, id, signal => state.client.execute({ text, context: state.context, signal }));
        } finally {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', abortHandler);
            preparing.delete(id);
        }
    }

    async function confirm({ sessionId, confirmationId, requestId }) {
        validateSession(sessionId);
        const approval = approvals.get(confirmationId);
        if (!approval || approval.expiresAt <= Date.now()) {
            approvals.delete(confirmationId);
            throw fail('confirmation_expired', '确认已失效，请重新准备并检查内容');
        }
        const state = sessions.get(approval.key);
        if (!state || state.closed || state.sessionId !== sessionId) throw fail('confirmation_denied', '确认不属于当前工具会话');
        if (state.busy) throw fail('task_busy', '请等待当前工具任务完成后再确认');
        // 先消费一次性能力；网络结果不明也不允许靠重复点击重新提交。
        approvals.delete(confirmationId);
        return run(state, requestId, signal => state.client.confirm({ confirmationId: approval.actualId, signal }));
    }

    function cancel(requestId) {
        const id = String(requestId || '');
        const controller = pending.get(id) || preparing.get(id)?.controller;
        if (!controller) return false;
        controller.abort();
        return true;
    }

    async function dispose(sessionId) {
        if (sessionId == null) disposed = true;
        for (const record of preparing.values()) {
            if (sessionId == null || record.sessionId === sessionId) record.controller.abort();
        }
        const work = [];
        for (const [key, state] of sessions) {
            if (sessionId != null && state.sessionId !== sessionId) continue;
            state.closed = true;
            state.controllers.forEach(controller => controller.abort());
            clearApprovals(state);
            sessions.delete(key);
            if (state.client) work.push(Promise.resolve().then(() => state.client.dispose()).catch(() => {}));
        }
        await Promise.all(work);
    }

    return { describe, execute, confirm, cancel, dispose };
}

module.exports = { createToolProviderManager, readDescriptor, publicDescriptor, viewResult, isInside, PROTOCOL_VERSION };
