import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addChildAtFocus,
  addChildField,
  applyFieldType,
  buildCrumbs,
  getNodeAtPath,
  parseFieldPath,
  removeFieldAtPath,
  parseUnitFieldsJson,
  renderUnitFieldTree,
  stringifyUnitFields,
} from '../src/panel/unit-field-editor.js';

const npcTree = [
  {
    key: 'npc', type: 'map', keyName: '正式名', desc: '固定人物。',
    values: {
      type: 'object',
      properties: [
        { key: 'presence', type: 'string', desc: '在场状态。' },
        { key: 'profile', type: 'object', desc: '资料。', properties: [
          { key: 'occupation', type: 'string', desc: '职业。' },
        ] },
      ],
    },
  },
  { key: 'world', type: 'map', keyName: 'current', desc: '时间锚点。', values: { type: 'object', properties: [
    { key: 'world_time', type: 'string', desc: '世界时刻。' },
  ] } },
];

test('默认只渲染当前层，不把整棵子树铺开', () => {
  const html = renderUnitFieldTree(npcTree, { view: 'tree' });
  assert.match(html, /value="npc"/);
  assert.match(html, /value="world"/);
  assert.match(html, /打开内部 · 2/);
  assert.match(html, /value="object" selected/);
  assert.equal(html.includes('对象（键是名字）'), false);
  assert.equal(html.includes('value="presence"'), false);
  assert.equal(html.includes('value="occupation"'), false);
  assert.match(html, /全部字段/);
});

test('进入按名索引后只看到这一层的取值字段', () => {
  const html = renderUnitFieldTree(npcTree, { view: 'tree', focus: [0] });
  assert.match(html, />npc</);
  assert.match(html, /value="正式名"/);
  assert.match(html, /value="presence"/);
  assert.match(html, /value="profile"/);
  assert.match(html, /打开内部 · 1/);
  assert.match(html, /返回上一级/);
  assert.equal(html.includes('value="occupation"'), false);
  assert.equal(html.includes('value="world_time"'), false);
});

test('再进入对象后只看到对象自己的子字段', () => {
  const html = renderUnitFieldTree(npcTree, { view: 'tree', focus: [0, 'values', 'properties', 1] });
  assert.match(html, /value="occupation"/);
  assert.equal(html.includes('value="presence"'), false);
  assert.deepEqual(buildCrumbs(npcTree, [0, 'values', 'properties', 1]).map(item => item.label), ['全部字段', 'npc', 'profile']);
});

test('路径能取到嵌套节点，删除只动那一层', () => {
  const fields = structuredClone(npcTree);
  const agePath = [0, 'values', 'properties', 1, 'properties', 0];
  assert.equal(getNodeAtPath(fields, agePath).key, 'occupation');
  assert.equal(removeFieldAtPath(fields, [0, 'values', 'properties', 0]), true);
  assert.deepEqual(fields[0].values.properties.map(item => item.key), ['profile']);
});

test('在当前焦点层新增子字段，不会写到别的根上', () => {
  const fields = structuredClone(npcTree);
  assert.equal(addChildAtFocus(fields, [0]), true);
  assert.equal(fields[0].values.properties.at(-1).key, 'new_field');
  assert.equal(fields[1].values.properties.length, 1);
  assert.equal(addChildField(fields[0]), true);
});

test('JSON 视图渲染长文本框，树形仍按层展开', () => {
  const json = renderUnitFieldTree(npcTree, { view: 'json' });
  assert.match(json, /u-f-json/);
  assert.match(json, /&quot;key&quot;: &quot;npc&quot;/);
  assert.equal(json.includes('打开内部'), false);
  const tree = renderUnitFieldTree(npcTree, { view: 'tree' });
  assert.match(tree, /打开内部 · 2/);
});

test('粘贴字段数组、单对象或 {fields} 都能解析成树', () => {
  const fromArray = parseUnitFieldsJson(stringifyUnitFields(npcTree));
  assert.equal(fromArray.ok, true);
  assert.equal(fromArray.fields[0].type, 'map');
  assert.equal(fromArray.fields[0].values.properties[1].properties[0].key, 'occupation');

  const fromOne = parseUnitFieldsJson(JSON.stringify(npcTree[0]));
  assert.equal(fromOne.ok, true);
  assert.equal(fromOne.fields.length, 1);
  assert.equal(fromOne.fields[0].key, 'npc');

  const fromWrap = parseUnitFieldsJson(JSON.stringify({ fields: npcTree }));
  assert.equal(fromWrap.ok, true);
  assert.equal(fromWrap.fields.length, 2);

  const bad = parseUnitFieldsJson('{npc:');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /JSON 解析失败/);
});

test('损坏的 data-fpath 解析为空，不会误删根字段', () => {
  assert.equal(parseFieldPath('不是json'), null);
  assert.equal(removeFieldAtPath([{ key: 'npc', type: 'string' }], parseFieldPath('[]')), false);
});
