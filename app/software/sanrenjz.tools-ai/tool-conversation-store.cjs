'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function createToolConversationStore(resolveDataDirectory) {
    let queue = Promise.resolve();
    let filePromise;
    const file = () => {
        if (!filePromise) filePromise = Promise.resolve().then(resolveDataDirectory).then(directory => {
            if (typeof directory !== 'string' || !directory) throw new Error('插件数据目录不可用');
            return path.join(directory, 'assistant-tool-conversations', 'conversations.json');
        }).catch(error => { filePromise = null; throw error; });
        return filePromise;
    };
    async function read() {
        const target = await file();
        let content;
        try { content = await fs.promises.readFile(target, 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') return []; throw error; }
        const records = JSON.parse(content);
        if (!Array.isArray(records)) throw new Error('工具聊天记录损坏，原文件已保留');
        return records;
    }
    async function write(records) {
        const target = await file();
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const staging = `${target}.${crypto.randomUUID()}.tmp`;
        try {
            await fs.promises.writeFile(staging, JSON.stringify(records), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
            await fs.promises.rename(staging, target);
        } finally { await fs.promises.unlink(staging).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    }
    function serial(operation) {
        const result = queue.then(operation);
        queue = result.catch(() => {});
        return result;
    }
    return {
        list: () => serial(read),
        save: conversation => serial(async () => {
            if (!conversation?.id || !Array.isArray(conversation.messages)) throw new Error('工具聊天记录无效');
            // 拒绝任何残留的执行能力，即使调用方误把实时结果传给存储也不会恢复发送按钮。
            const copy = JSON.parse(JSON.stringify(conversation));
            copy.toolConversation = true;
            for (const message of copy.messages) {
                if (message.toolResult) {
                    delete message.toolResult.confirmation;
                    delete message.toolResult.confirmationId;
                    delete message.toolResult.context;
                }
            }
            const records = await read();
            const remaining = records.filter(item => item.id !== copy.id);
            if (copy.messages.length) remaining.push(copy);
            await write(remaining);
            return true;
        }),
        remove: id => serial(async () => {
            const records = await read();
            const remaining = records.filter(item => item.id !== id);
            if (remaining.length === records.length) return false;
            await write(remaining);
            return true;
        }),
        clear: () => serial(async () => { await write([]); return true; })
    };
}

module.exports = { createToolConversationStore };
