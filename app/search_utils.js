'use strict';

const aliases = new Map([
    ['ai语音输入法', ['语音转文字', '语音识别', '语音听写', '语音转文本']],
    ['ai 屏幕翻译', ['划词翻译', '屏幕取词', '图片翻译', '截屏翻译']],
    ['图片压缩', ['图片瘦身', '减小图片大小', '把图片压小']],
    ['二维码与条码工具', ['生成二维码', '扫码']],
    ['文件批处理中心', ['批量改名', '批量重命名']],
    ['pdf合并', ['合并多个pdf', '把pdf合在一起']],
    ['pdf拆分', ['分割pdf', '拆开pdf']]
]);

// 只在主进程重建目录时转换标题，不给片段正文、路径或用户输入建立拼音索引。
function searchTerms(title) {
    const name = String(title || '').trim().toLowerCase();
    const terms = [name, ...(aliases.get(name) || [])];
    if (/\p{Script=Han}/u.test(name)) {
        const { pinyin } = require('pinyin-pro');
        const words = pinyin(name.slice(0, 120), { type: 'array', toneType: 'none', nonZh: 'consecutive' })
            .map(s => s.replace(/\s/g, '')).filter(Boolean);
        terms.push(words.join(''), words.map(s => s[0]).join(''));
    }
    return terms;
}

// 主界面按插件过滤，只读取已有清单，不触发片段扫描或 Python 环境检查。
function cardSearchText(plugin) {
    const labels = new Set([plugin.name]);
    for (const feature of Array.isArray(plugin.features) ? plugin.features : []) {
        for (const cmd of Array.isArray(feature?.cmds) ? feature.cmds : []) {
            const values = typeof cmd === 'string' ? cmd : cmd?.label;
            for (const value of [values].flat()) if (typeof value === 'string') labels.add(value);
        }
    }
    return [...labels].flatMap(searchTerms).join('\n');
}

function entryKey(identity) {
    return require('crypto').createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function prepareSearch(plugins, contents) {
    function index(item, title, identity) {
        const terms = searchTerms(title);
        const searchKey = identity && entryKey(identity);
        return { ...item, searchKey, searchTerms: terms };
    }
    return {
        plugins: plugins.map(p => index(p, p.name, p.id && [p.id])),
        contents: contents.map(c => {
            if (c.contentType !== 'command') return c;
            // 同一功能代码可接收多种不同指令（如 PDF 合并和拆分），只归并确认等价的别名。
            const equivalent = c.pluginId === 'tools:sanrenjz-tools-image-optimizer'
                && c.featureCode === 'plugin-market-image-compressor'
                && ['图片压缩', '压缩图片', 'image compress', '用图片优化器处理'].includes(c.command);
            const command = equivalent ? '图片压缩' : c.command || c.title;
            return index(c, c.title, c.pluginId && [c.pluginId, c.featureCode, command]);
        })
    };
}

// 仅对较长的拉丁词做一次插入、删除、替换或相邻换位，避免短缩写误触发。
function nearWord(query, term) {
    if (Math.abs(query.length - term.length) > 1 || !/^[a-z]+$/.test(term)) return false;
    let i = 0;
    while (i < query.length && query[i] === term[i]) i++;
    if (query.length !== term.length) {
        const [longer, shorter] = query.length > term.length ? [query, term] : [term, query];
        return longer.slice(i + 1) === shorter.slice(i);
    }
    return query.slice(i + 1) === term.slice(i + 1) || (query[i] === term[i + 1]
        && query[i + 1] === term[i] && query.slice(i + 2) === term.slice(i + 2));
}

function searchWords(raw) {
    return [...new Set(raw.toLowerCase().split(/\s+|(?<=\p{Script=Han})(?=[a-z])|(?<=[a-z])(?=\p{Script=Han})/u).filter(Boolean))];
}

function searchCatalog(query, plugins, contents, limit = 50, history = {}) {
    const raw = String(query || '').toLowerCase().trim();
    const keywords = searchWords(raw);
    const results = [], corrections = [];
    const canCorrect = /^[a-z]{5,40}$/.test(raw);
    const priority = item => item.type === 'plugin' ? 2 : Number(item.contentType === 'command');
    function visit(item, type) {
        const state = item.searchKey && history[item.searchKey];
        const favorite = state?.favorite === true;
        const used = state?.used || 0;
        if (!raw && !favorite && !used) return;
        const plugin = type === 'plugin';
        const name = String((plugin ? item.name : item.title) || '').toLowerCase();
        const title = String(plugin ? item.searchText ?? [name, item.description].join('\n') : item.searchTitle ?? name).toLowerCase();
        const body = plugin ? '' : [item.searchBody ?? item.content, item.preview].join('\n').toLowerCase();
        const terms = item.searchTerms || [];
        const alias = state?.alias?.toLowerCase();
        const aliasMatches = alias === raw;
        let matched = 0, score = 0;
        for (const word of keywords) {
            if (name === word || aliasMatches) score += 150;
            else if (name.includes(word)) score += 100;
            else if (terms.includes(word)) score += 85;
            else if (title.includes(word)) score += 75;
            else if (word.length >= 2 && terms.some(s => s.includes(word))) score += 55;
            else if (body.includes(word)) score += 30;
            else continue;
            matched++;
        }
        const correction = raw && !matched && canCorrect && terms.some(t => nearWord(raw, t));
        if (raw && !matched && !correction) return;
        if (raw && (name === raw || alias === raw)) score += 200;
        const result = { ...item, type, score, favorite, used, frequency: state?.count || 0, alias: state?.alias,
            matchedKeywordsCount: matched, totalKeywords: keywords.length, correction: !!correction };
        (correction ? corrections : results).push(result);
    }
    for (const item of plugins || []) visit(item, 'plugin');
    for (const item of contents || []) visit(item, 'content');
    // 先保留关键词覆盖和类型优先级。使用频率仅用于同等相关的结果。
    const sorted = results.length ? results : corrections;
    sorted.sort((a, b) => raw
        ? b.matchedKeywordsCount - a.matchedKeywordsCount || priority(b) - priority(a)
            || Number(b.favorite) - Number(a.favorite) || b.score - a.score || b.frequency - a.frequency || b.used - a.used
        : Number(b.favorite) - Number(a.favorite) || b.used - a.used);
    const seen = new Set();
    return sorted.filter(item => {
        if (!item.searchKey) return true;
        if (seen.has(item.searchKey)) return false;
        seen.add(item.searchKey);
        return true;
    }).slice(0, limit);
}

module.exports = { searchCatalog, prepareSearch, searchWords, cardSearchText, entryKey };
