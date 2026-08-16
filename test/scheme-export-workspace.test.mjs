// 方案导出独立于 spec 工作区（config-assistant-workflow 任务 13）。
// - Property 17：导出不含工作区（Validates: Requirements 9.1, 9.2, 9.4）——单独一条 fast-check，≥100 次迭代。
// - 单元测试：导入一个不含工作区字段的正常方案不报错、正常投影（Validates: Requirements 9.3）。
//
// 背景：SpecWorkspace（当前相位/需求·设计·任务清单产物/闸门/对话历史/mode/status 等过程态）存于
// 独立 IndexedDB（workspace-store），本就不在方案对象里。exportScheme 采用严格字段白名单投影
// （id/name + SCHEME_FIELDS），即便工作区字段被误挂到方案对象上也会被剔除。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import { getNodeTestApi } from '../src/test-api.js';

const api = getNodeTestApi();

// 工作区「过程态」专属键（均不在 SCHEME_FIELDS 内，故白名单投影必然剔除）。
const WORKSPACE_PROCESS_KEYS = [
  'schemeId', 'mode', 'phase', 'status', 'artifacts', 'gates', 'messages', 'createdAt', 'updatedAt',
];
// 工作区容器键（若整块工作区被误挂到方案对象上）。
const WORKSPACE_CONTAINER_KEYS = ['specWorkspace', '__workspace__', 'workspace'];

// ---- SpecWorkspace 随机生成器（对照 design.md 数据模型）----
const arbArtifact = fc.record({
  kind: fc.constantFrom('requirements', 'design', 'tasks'),
  content: fc.string(),
  revision: fc.nat(),
  approved: fc.boolean(),
});

const arbMessage = fc.record({
  id: fc.string(),
  seq: fc.nat(),
  role: fc.constantFrom('user', 'assistant', 'system'),
  kind: fc.constantFrom('narration', 'summary', 'artifact', 'diff', 'phase_banner', 'question'),
  text: fc.string(),
});

const arbWorkspace = fc.record({
  id: fc.string(),
  schemeId: fc.string(),
  mode: fc.constantFrom('lite', 'full'),
  phase: fc.constantFrom('clarify', 'design', 'tasks', 'execute'),
  status: fc.constantFrom('active', 'paused', 'applied', 'discarded'),
  artifacts: fc.record(
    { requirements: arbArtifact, design: arbArtifact, tasks: arbArtifact },
    { requiredKeys: [] },
  ),
  gates: fc.record(
    {
      requirements: fc.constantFrom('pending', 'approved'),
      design: fc.constantFrom('pending', 'approved'),
      tasks: fc.constantFrom('pending', 'approved'),
    },
    { requiredKeys: [] },
  ),
  messages: fc.array(arbMessage, { maxLength: 5 }),
  createdAt: fc.nat(),
  updatedAt: fc.nat(),
});

// =====================================================================
// Feature: config-assistant-workflow, Property 17: 导出不含工作区
test('// Feature: config-assistant-workflow, Property 17: 导出不含工作区', () => {
  fc.assert(
    fc.property(arbWorkspace, (ws) => {
      // 每轮以默认方案为基准，避免跨迭代状态泄露。
      api.setTestConfig({});
      const scheme = api.getScheme();

      // 混挂：把整块工作区（容器键）与散落的工作区过程态键都挂到方案对象上，
      // 模拟「工作区字段意外进入方案对象」的最坏情形。
      for (const k of WORKSPACE_CONTAINER_KEYS) scheme[k] = structuredClone(ws);
      for (const k of Object.keys(ws)) scheme[k] = structuredClone(ws[k]);

      const json = api.exportScheme();
      const obj = JSON.parse(json);

      // 断言 1：导出对象不含任何工作区过程态键。
      for (const k of WORKSPACE_PROCESS_KEYS) {
        assert.ok(!Object.prototype.hasOwnProperty.call(obj, k), `导出不应含工作区过程态键 ${k}`);
      }
      // 断言 2：导出对象不含任何工作区容器键。
      for (const k of WORKSPACE_CONTAINER_KEYS) {
        assert.ok(!Object.prototype.hasOwnProperty.call(obj, k), `导出不应含工作区容器键 ${k}`);
      }
      // 断言 3（正向）：合法方案字段仍随导出承载（白名单未过度剔除）。
      assert.ok(Array.isArray(obj.units), '导出仍应含方案 units');
      assert.ok('showcaseHtml' in obj, '导出仍应含方案 showcaseHtml');
    }),
    { numRuns: 100 },
  );
});

// =====================================================================
// 单元测试：导入一个不含工作区字段的正常方案不报错、正常投影（Req 9.3）。
test('导入不含工作区状态的方案不报错并正常投影', () => {
  api.setTestConfig({});
  // 导出的正常方案本就不含工作区字段，作为「干净方案」输入。
  const json = api.exportScheme();
  const parsed = JSON.parse(json);
  for (const k of [...WORKSPACE_PROCESS_KEYS.filter(x => x !== 'schemeId'), ...WORKSPACE_CONTAINER_KEYS]) {
    assert.ok(!(k in parsed), `干净方案不应含工作区字段 ${k}`);
  }

  // 导入不应抛错，返回新方案 id。
  let newId;
  assert.doesNotThrow(() => { newId = api.importScheme(json, { activate: true }); });
  assert.ok(newId, 'importScheme 应返回新方案 id');

  // 导入后正常投影：当前方案含预期的方案字段。
  const scheme = api.getScheme();
  assert.equal(scheme.id, newId);
  assert.ok(Array.isArray(scheme.units), '导入方案应正常投影出 units');
  assert.ok(typeof scheme.showcaseHtml === 'string', '导入方案应正常投影出 showcaseHtml');
});
