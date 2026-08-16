import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';
import { createWorkflowEngine } from '../src/agent/workflow.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';
import {
  previewRegex,
  previewFormatFix,
  parseSelectEjsRefs,
  clipWorldbookContent,
  buildAppliedWriteback,
  mergeWritebackContent,
} from '../src/agent/spec-preview.js';

function baseDraft() {
  return {
    id: 's1',
    name: '测试方案',
    units: [{ id: 'u1', name: '好感', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'affection', type: 'number' }] } } } }],
    review: { outputs: [] },
    regexes: [{ id: 'rx1', scriptName: '去括号', findRegex: '/\\(.+?\\)/g', replaceString: '' }],
    formatFix: { enabled: true, bodyTagsText: '<now_plot></now_plot>', bodyExcludeTagsText: '<think></think>' },
    worldbook: { selectedProfileId: 'default', profiles: { default: { id: 'default', name: '默认', selectEjs: "getWorldInfo('当前变量')" } } },
  };
}

test('previewRegex：样例命中并给出替换', () => {
  const res = previewRegex({ findRegex: '/\\(.+?\\)/g', replaceString: '', sample: '你好(旁白)世界' });
  assert.equal(res.ok, true);
  assert.equal(res.matchCount, 1);
  assert.equal(res.matches[0].match, '(旁白)');
});

test('previewFormatFix：切出取正文标签并丢掉排除标签', () => {
  const res = previewFormatFix(
    { enabled: true, bodyTagsText: '<now_plot></now_plot>', bodyExcludeTagsText: '<think></think>' },
    '<now_plot>正文<think>秘密</think>还在</now_plot>',
  );
  assert.equal(res.matched, true);
  assert.match(res.body, /正文/);
  assert.doesNotMatch(res.body, /秘密/);
});

test('parseSelectEjsRefs：抽出 getWorldInfo 点名', () => {
  const refs = parseSelectEjsRefs("getWorldInfo('当前变量'); getWorldInfo('主书', '长期总结');");
  assert.deepEqual(refs, [{ entry: '当前变量' }, { book: '主书', entry: '长期总结' }]);
});

test('clipWorldbookContent：默认截断，full 回全文', () => {
  const long = '字'.repeat(600);
  const clipped = clipWorldbookContent(long, false, 500);
  assert.equal(clipped.excerpted, true);
  assert.equal(clipped.contentLength, 600);
  assert.ok(clipped.content.length < 600);
  assert.equal(clipWorldbookContent(long, true, 500).excerpted, false);
});

test('预览工具挂在工具集上', async () => {
  const tk = createToolset(baseDraft(), { validateScheme });
  const names = tk.specs.map((s) => s.function.name);
  assert.ok(names.includes('preview_regex'));
  assert.ok(names.includes('preview_format_fix'));
  assert.ok(names.includes('preview_select_ejs'));
  const rx = tk.execute({ name: 'preview_regex', args: { id: 'rx1', sample: '你好(旁白)世界' } });
  assert.equal(rx.structured.matchCount, 1);
  const ff = tk.execute({ name: 'preview_format_fix', args: { sample: '<now_plot>可见</now_plot>' } });
  assert.match(ff.structured.body, /可见/);
  const ejs = await tk.execute({ name: 'preview_select_ejs', args: {} });
  assert.equal(ejs.structured.refs[0].entry, '当前变量');
});

test('大改写工具会自动备份一次', () => {
  const backups = [];
  const baseline = { id: 's1', name: '原方案', units: [] };
  const tk = createToolset(baseDraft(), {
    validateScheme,
    changeBaselineDraft: baseline,
    duplicateScheme: (sourceId, opts = {}) => {
      const backup = { id: 's1_bak', name: (opts.scheme && opts.scheme.name) || '原方案-备份' };
      backups.push({ sourceId, backup });
      return backup;
    },
  });
  tk.execute({
    name: 'upsert_unit',
    args: {
      unit: {
        id: 'u2',
        name: '新单元',
        enabled: true,
        trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'x', type: 'string' }] } } },
      },
    },
  });
  tk.execute({
    name: 'upsert_unit',
    args: {
      unit: {
        id: 'u3',
        name: '另一个',
        enabled: true,
        trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'y', type: 'string' }] } } },
      },
    },
  });
  assert.equal(backups.length, 1, '同一会话只自动备份一次');
  assert.equal(backups[0].backup.name, '原方案');
});

test('applyDraft 把实际配置回写到 design', () => {
  const engine = createWorkflowEngine({
    now: () => Date.parse('2026-08-16T08:00:00Z'),
    draft: baseDraft(),
  });
  engine.loadWorkspace({
    id: 'ws1',
    mode: 'full',
    phase: 'execute',
    status: 'finished',
    artifacts: {
      design: { kind: 'design', content: '用好感单元写库', revision: 1, approved: true },
      requirements: { kind: 'requirements', items: [{ id: 'REQ-1', title: '好感可见', acceptance: ['有字段'] }] },
      tasks: { kind: 'tasks', items: [{ id: 'T1', title: 'upsert_unit', status: 'done' }] },
    },
    gates: { design: 'approved', requirements: 'approved', tasks: 'approved' },
    backupSchemeName: '测试方案-备份-1',
  });
  const after = engine.applyDraft('已应用改动到方案。');
  assert.match(after.artifacts.design.content, /落地回写/);
  assert.match(after.artifacts.design.content, /好感/);
  assert.match(after.artifacts.design.content, /REQ-1/);
  assert.match(after.artifacts.design.content, /测试方案-备份-1/);
});

test('buildSystemPrompt 只在有 steering 时注入固定要求', () => {
  const empty = buildSystemPrompt({ schemeName: 'X' });
  assert.doesNotMatch(empty, /用户固定要求/);
  const withSteer = buildSystemPrompt({ schemeName: 'X', steering: '不要改正则' });
  assert.match(withSteer, /用户固定要求/);
  assert.match(withSteer, /不要改正则/);
});

test('writeback 合并不会重复堆叠', () => {
  const first = mergeWritebackContent('设计正文', '单元：A');
  const second = mergeWritebackContent(first, '单元：B');
  assert.equal((second.match(/## 落地回写/g) || []).length, 1);
  assert.match(second, /单元：B/);
  assert.doesNotMatch(second, /单元：A/);
});
