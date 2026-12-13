'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareSearch, searchCatalog, cardSearchText } = require('../app/search_utils');
const plugins = [], contents = [];
for (const folder of require('../config/public-plugins.json').tools) {
    const p = require('../app/software/' + folder + '/plugin.json');
    const id = 'tools:' + folder;
    plugins.push({ id, name: p.pluginName, description: p.description });
    for (const feature of p.features || []) {
        for (const cmd of feature.cmds || []) {
            for (const title of [typeof cmd === 'string' ? cmd : cmd.label].flat().filter(Boolean)) {
                contents.push({ pluginId: id, title, command: title, content: feature.explain, featureCode: feature.code, contentType: 'command' });
            }
        }
    }
}
const catalog = prepareSearch(plugins, contents);
const find = q => searchCatalog(q, catalog.plugins, catalog.contents);

test('公开插件目录支持拼音、口语别名及前后换序的 PDF 操作', () => {
    for (const query of ['tpys', 'tupianyasuo', '图片压缩', '图片瘦身']) {
        assert.deepEqual(find(query).map(r => r.title), ['图片压缩']);
    }
    assert.equal(find('ewm')[0].name, '二维码与条码工具');
    assert.equal(find('语音转文字')[0].name, 'AI语音输入法');
    assert.equal(find('PDF')[0].name, 'PDF 页面工作台');
    for (const query of ['合并PDF', 'PDF合并', 'pdf 合并']) {
        assert(find(query).some(r => r.command === 'pdf合并' && r.matchedKeywordsCount === 2));
    }
    const commands = find('pdf').map(r => r.command);
    for (const cmd of ['pdf合并','pdf拆分','pdf旋转']) assert(commands.includes(cmd));
    assert.equal(find('压缩图片')[0].command, '压缩图片');
    assert.equal(find('压缩图片')[0].searchKey, find('图片压缩')[0].searchKey);
});

test('单次拼写纠错只在没有直接匹配时使用，短词不猜测', () => {
    for (const query of ['tupianyasou','tupianyasuu','tupianyaasuo','tupianyauo']) {
        const first = find(query)[0];
        assert.equal(first.title, '图片压缩');
        assert.equal(first.correction, true);
    }
    assert(!find('tpyz').some(r => r.correction));
    const { plugins } = prepareSearch([{ id:'tools:1', name:'hello' }, { id:'tools:2', name:'hella' }], []);
    assert.deepEqual(searchCatalog('hella', plugins, []).map(r => r.name), ['hella']);
});

test('同名插件按稳定身份区分，使用次数不覆盖多词匹配，移除后无残留结果', () => {
    const { plugins } = prepareSearch([{ id:'tools:a', name:'报表' }, { id:'python:a', name:'报表', description:'统计' }], []);
    const [a, b] = plugins;
    const history = { [a.searchKey]: { used: 1, count: 1, alias: '日报 ABC' }, [b.searchKey]: { used: 2, count: 8 } };
    const run = q => searchCatalog(q, plugins, [], 50, history);
    assert.equal(run('报表')[0].id, b.id);
    history[a.searchKey].favorite = true;
    assert.equal(run('报表')[0].id, a.id);
    assert.equal(run('报表 统计')[0].id, b.id);
    assert.equal(run('日报 ABC')[0].id, a.id);
    assert.deepEqual(run('').map(r => r.id), [a.id, b.id]);
    assert.deepEqual(searchCatalog('', [b], [], 50, history).map(r => r.id), [b.id]);
    assert.match(cardSearchText({name:'示例',features:[{cmds:[{label:['图片压缩']}]}]}), /tpys/);
});

