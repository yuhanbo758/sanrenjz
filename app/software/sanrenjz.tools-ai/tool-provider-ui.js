(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AssistantToolUI = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    function text(value, limit = 100000) {
        if (value == null) return '';
        if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? item : item?.address || item?.email || item?.name || '').filter(Boolean).join(', ').slice(0, limit);
        if (typeof value === 'object') return String(value.email || value.address || value.name || '').slice(0, limit);
        return String(value).slice(0, limit);
    }

    // 历史记录只保留可读结果；一次性确认能力永不持久化或在回放时恢复。
    function historySnapshot(result) {
        const copy = JSON.parse(JSON.stringify(result || {}));
        delete copy.confirmation;
        delete copy.confirmationId;
        delete copy.context;
        delete copy.sessionId;
        return copy;
    }

    function summarize(result) {
        const parts = [text(result?.text)];
        if (Array.isArray(result?.items) && result.items.length) {
            parts.push(result.items.slice(0, 100).map((item, index) => `${index + 1}. ${text(item.title || item.subject || item.name || item.label, 500)}${item.from ? ` · ${text(item.from, 300)}` : ''}`).join('\n'));
        }
        if (result?.draft) {
            const draft = result.draft;
            parts.push(`草稿\n发件账号：${text(draft.from || draft.accountEmail || draft.account || draft.accountId)}\n收件人：${text(draft.to)}\n抄送：${text(draft.cc)}\n密送：${text(draft.bcc)}\n主题：${text(draft.subject)}\n\n${text(draft.text)}`);
            if (draft.attachments?.length) parts.push(`附件：${draft.attachments.map(item => text(item.filename || item.name)).join('、')}`);
        }
        return parts.filter(Boolean).join('\n\n') || '工具任务已完成。';
    }

    function render(container, result, options = {}) {
        const document = container.ownerDocument;
        const card = document.createElement('div');
        card.className = 'tool-result-card';
        const paragraph = (value, className) => {
            const element = document.createElement('div');
            if (className) element.className = className;
            element.textContent = text(value);
            return element;
        };
        if (result?.text) card.appendChild(paragraph(result.text, 'tool-result-text'));
        if (Array.isArray(result?.items) && result.items.length) {
            const list = document.createElement('ol');
            list.className = 'tool-result-items';
            result.items.slice(0, 100).forEach((item, index) => {
                const row = document.createElement('li');
                row.appendChild(paragraph(item.title || item.subject || item.name || item.label || `第 ${index + 1} 项`, 'tool-item-title'));
                const detail = [text(item.from, 500), text(item.date, 100), text(item.preview, 1000)].filter(Boolean).join(' · ');
                if (detail) row.appendChild(paragraph(detail, 'tool-item-detail'));
                list.appendChild(row);
            });
            card.appendChild(list);
        }
        if (result?.draft) {
            const draft = result.draft;
            const preview = document.createElement('section');
            preview.className = 'tool-draft-preview';
            preview.appendChild(paragraph('邮件草稿 · 请核对全部内容', 'tool-draft-heading'));
            for (const [label, value] of [
                ['发件账号', draft.from || draft.accountEmail || draft.account || draft.accountId],
                ['收件人', draft.to], ['抄送', draft.cc], ['密送', draft.bcc], ['主题', draft.subject]
            ]) preview.appendChild(paragraph(`${label}：${text(value)}`));
            const attachments = Array.isArray(draft.attachments) ? draft.attachments : [];
            preview.appendChild(paragraph(`附件：${attachments.length ? attachments.map(item => text(item.filename || item.name)).join('、') : '无'}`));
            preview.appendChild(paragraph(draft.text || '', 'tool-draft-body'));
            card.appendChild(preview);
        }
        if (result?.confirmation && options.allowConfirm === true && typeof options.onConfirm === 'function') {
            const confirmation = result.confirmation;
            const status = paragraph('发送需要本次点击确认；修改草稿或重新打开对话后，此确认失效。', 'tool-confirm-status');
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'tool-confirm-button';
            button.textContent = '确认以上内容并发送';
            button.addEventListener('click', async () => {
                if (button.disabled) return;
                button.disabled = true;
                if (!confirmation.confirmationId || new Date(confirmation.expiresAt).getTime() <= Date.now()) {
                    status.textContent = '确认已失效，请重新准备草稿。';
                    return;
                }
                status.textContent = '正在提交，请勿重复操作…';
                try {
                    const outcome = await options.onConfirm(confirmation.confirmationId);
                    status.textContent = text(outcome?.text || '工具已返回发送结果。');
                } catch (error) {
                    status.textContent = `提交未完成：${error.message || '请重新检查发送状态'}`;
                }
            });
            card.append(status, button);
        } else if (options.history && result?.draft) {
            card.appendChild(paragraph('历史草稿预览；如需发送，请在当前对话重新检查并确认。', 'tool-confirm-status'));
        }
        container.appendChild(card);
        return card;
    }

    return { render, summarize, historySnapshot };
});
