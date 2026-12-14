'use strict';

function detectTextContextTypes(textValue, hasImage = false) {
    const text = String(textValue || '').trim();
    const types = new Set();
    if (hasImage) types.add('image');
    if (!text) {
        if (types.size === 0) types.add('empty');
        return Array.from(types);
    }
    types.add('text');
    if (/^https?:\/\/\S+$/i.test(text)) types.add('url');
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) types.add('email');
    if (/^[\d+\-*/().\s]+$/.test(text) && /\d/.test(text)) types.add('expression');
    if (/[\u4e00-\u9fff]/.test(text)) types.add('chinese');
    if (/[a-zA-Z]/.test(text)) types.add('english');
    if (/^(\{|\[)[\s\S]*(\}|\])$/.test(text)) {
        try { JSON.parse(text); types.add('json'); } catch (_) { }
    }
    if (/\b(function|const|let|var|class|def|import|SELECT|INSERT|UPDATE)\b|=>|<\/?[a-z][^>]*>/i.test(text)) types.add('code');
    return Array.from(types);
}

// 结构化内容优先于语言特征，例如 JSON 和网址含英文字母也不应首先推荐翻译。
const scenes = [
    ['pdf', 'PDF 文件', /pdf|页面提取/i],
    ['table', '表格文件', /csv|表格|数据表/i],
    ['image', '图片', /图片|识图|ocr|图像|image/i],
    ['file', '文件', /文件|重命名|校验|路径/i],
    ['directory', '文件夹', /目录|文件夹|终端|路径/],
    ['url', '网址', /链接|网页|浏览器|二维码|url/i],
    ['email', '邮箱', /邮件|邮箱|email/i],
    ['expression', '算式', /计算|算式|calculator/i],
    ['json', 'JSON', /json|结构化数据/i],
    ['code', '代码', /代码|格式化|正则|sql/i],
    ['english', '英文', /翻译|朗读|translate/i],
    ['chinese', '中文', /润色|改写|摘要|写作|翻译/],
    ['text', '文本', /文本|复制|提取/]
];

function sceneFor(types, action) {
    const scene = scenes.find(([type]) => types.includes(type));
    if (!scene) return { label: '常用操作', recommended: false };
    const words = [action.title, action.feature?.explain, action.category].filter(Boolean).join(' ');
    return { label: scene[1], recommended: scene[2].test(words) };
}

// 只识别数字、括号和四则运算，不把剪贴板交给脚本求值。长度限制也约束括号嵌套。
function calculateText(text) {
    if (typeof text !== 'string' || text.length > 256 || !/^[\d+\-*/().\s]+$/.test(text) || !/[+\-*/]/.test(text)) return null;
    const tokens = text.match(/\d+\.?\d*|\.\d+|\S/g);
    let pos = 0;
    function factor() {
        const token = tokens[pos++];
        if (token === '-') return -factor();
        if (token === '+') return factor();
        if (token === '(') {
            const n = sum();
            return tokens[pos++] === ')' ? n : NaN;
        }
        const n = Number(token);
        return Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : NaN;
    }
    function product() {
        let n = factor();
        while (tokens[pos] === '*' || tokens[pos] === '/') {
            n = tokens[pos++] === '*' ? n * factor() : n / factor();
        }
        return n;
    }
    function sum() {
        let n = product();
        while (tokens[pos] === '+' || tokens[pos] === '-') {
            n = tokens[pos++] === '+' ? n + product() : n - product();
        }
        return n;
    }
    const n = sum();
    if (pos !== tokens.length || !Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return null;
    return String(Number.isInteger(n) ? n : Number(n.toPrecision(15)));
}

function compactJson(text) {
    if (typeof text !== 'string' || text.length > 1000000 || !detectTextContextTypes(text).includes('json')) return null;
    // 仅移除字符串外空白，保留大整数、转义序列和键顺序。
    return text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part.startsWith('"') ? part : '');
}

module.exports = { detectTextContextTypes, sceneFor, calculateText, compactJson };
