// 请求路由器属性测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 4，≥100 次迭代。
// 每条正确性属性由单独一条 fast-check 测试实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { classifyRequest, ADD_INTENT_KEYWORDS, STRUCTURE_TARGET_KEYWORDS, TWEAK_INTENT_KEYWORDS, CHAT_INTENT_PATTERNS } from '../src/agent/mode-router.js';

const RUNS = 100;

// ── 生成器 ──
// 明确落入某类的短语库：只读/微调库 与 结构新增库；用它们拼句，避免模棱两可输入导致 flaky。
const LITE_INTENTS = fc.constantFrom(...TWEAK_INTENT_KEYWORDS);
const FULL_INTENTS = fc.constantFrom(...ADD_INTENT_KEYWORDS);
const STRUCTURE_TARGETS = fc.constantFrom(...STRUCTURE_TARGET_KEYWORDS);

// 中性填充片段：本身不含任何意图关键词，用来把句子拼得更真实。
const NEUTRAL = fc.constantFrom('', '配置', '这个方案', '的设置', '请', '麻烦', '现在', '一下');

// 拼一句：中性前缀 + 意图关键词 + 中性后缀。
function sentence(prefix, intent, suffix) {
  return `${prefix}${intent}${suffix}`;
}

const containsAdd = (s) => ADD_INTENT_KEYWORDS.some((k) => s.includes(k));
const containsTweak = (s) => TWEAK_INTENT_KEYWORDS.some((k) => s.includes(k));
const matchesChatIntent = (s) => CHAT_INTENT_PATTERNS.some((p) => p.test(s));

// 只读方案快照（任意）：含 units / outputs，字段名随机。仅用于「是否引用现有结构」判定，
// 无论快照内容如何，都不应把 tweak 句翻成 full、或把 add 句翻成 lite。
const snapshotArb = fc.option(
  fc.record({
    units: fc.array(
      fc.record({ id: fc.string({ maxLength: 8 }), name: fc.string({ maxLength: 8 }), fields: fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 }) }),
      { maxLength: 3 },
    ),
    outputs: fc.array(fc.record({ id: fc.string({ maxLength: 8 }), name: fc.string({ maxLength: 8 }) }), { maxLength: 2 }),
  }),
  { nil: undefined },
);

// =====================================================================
// Feature: config-assistant-workflow, Property 4: 请求模式分类
// Validates: Requirements 2.1, 2.2, 2.3
// 四条子命题合为一条属性：
//   (a) 对任意文本，mode ∈ {lite, full}（总有确定判定，需求 2.1）；
//   (b) 仅含只读/微调意图 => lite（需求 2.2）；
//   (c) 含新增动作 + 明确配置结构名 => full（需求 2.3）；
//   (d) 闲聊/非配置意图 => lite（直接回答，不进工作流）。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 4: 请求模式分类', () => {
  // (a) 对任意请求文本与任意快照，返回 lite 或 full 之一。
  fc.assert(
    fc.property(fc.string(), snapshotArb, (text, snap) => {
      const res = classifyRequest(text, snap);
      assert.ok(res.mode === 'lite' || res.mode === 'full', `mode 应为 lite|full，实际 ${res.mode}`);
      // reason 可以为空（闲聊时不显示横幅）
      assert.equal(typeof res.reason, 'string');
    }),
    { numRuns: RUNS },
  );

  // (b) 仅含只读/微调意图（无任何结构新增关键词、非闲聊）=> lite。
  fc.assert(
    fc.property(NEUTRAL, LITE_INTENTS, NEUTRAL, snapshotArb, (prefix, intent, suffix, snap) => {
      const text = sentence(prefix, intent, suffix);
      // 约束到「只读/微调意图」输入空间：确保拼出的句子含微调意图且不含任何结构新增意图，且不是闲聊。
      fc.pre(containsTweak(text) && !containsAdd(text) && !matchesChatIntent(text));
      assert.equal(classifyRequest(text, snap).mode, 'lite', `期望 lite：${text}`);
    }),
    { numRuns: RUNS },
  );

  // (c) 含新增动作 + 明确配置结构名 => full（结构新增意图优先，无论是否夹带微调词或引用现有结构）。
  fc.assert(
    fc.property(NEUTRAL, FULL_INTENTS, STRUCTURE_TARGETS, NEUTRAL, snapshotArb, (prefix, intent, target, suffix, snap) => {
      const text = `${prefix}${intent}${target}${suffix}`;
      fc.pre(containsAdd(text) && target && !matchesChatIntent(text));
      assert.equal(classifyRequest(text, snap).mode, 'full', `期望 full：${text}`);
    }),
    { numRuns: RUNS },
  );
});

test('弱新增动词没有明确配置结构名时不应自动进入完整工作流', () => {
  const examples = [
    '做一个',
    '帮我做一个',
    '来一个',
    '弄一个',
    '做一个说明',
    '帮我做个检查',
    '我想做一个更清楚的解释',
  ];
  for (const text of examples) {
    const res = classifyRequest(text, {});
    assert.equal(res.mode, 'lite', `弱新增表达「${text}」不应由冷代码判 full`);
  }
});

test('新增功能 / 整套配置应进入完整工作流', () => {
  const examples = [
    '新增一个功能',
    '做个好感系统',
    '帮我配一套世界引擎',
    '我想要战斗时显示回合提示',
  ];
  for (const text of examples) {
    const res = classifyRequest(text, {});
    assert.equal(res.mode, 'full', `新功能「${text}」应判 full`);
  }
});

test('明确新增配置结构才进入完整工作流，reason 应包含动作和结构名', () => {
  const examples = [
    ['新增一个统计单元', /新增 -> 单元/],
    ['帮我做一个正则', /做一个 -> 正则/],
    ['创建世界书条目', /创建 -> 世界书条目/],
    ['搭建一个橱窗面板', /搭建 -> 橱窗|搭建 -> 面板/],
  ];
  for (const [text, reasonPattern] of examples) {
    const res = classifyRequest(text, {});
    assert.equal(res.mode, 'full', `明确结构新增「${text}」应判 full`);
    assert.match(res.reason, reasonPattern);
  }
});

// (d) 闲聊/非配置意图 => lite
test('闲聊/非配置意图应走 lite 且不显示模式横幅', () => {
  const chatExamples = [
    '你是谁？',
    '你的模型是什么？',
    '你是什么模型',
    '你好',
    'hi',
    'hello',
    '谢谢',
    '你能做什么',
    '你叫什么名字',
  ];
  for (const text of chatExamples) {
    const res = classifyRequest(text, {});
    assert.equal(res.mode, 'lite', `闲聊「${text}」应走 lite`);
    assert.equal(res.reason, '', `闲聊「${text}」不应显示模式横幅`);
  }
});

// (e) 无意义短句 => lite（不贸然进完整工作流）
test('含糊 / 无意义输入应走 lite', () => {
  const vagueExamples = ['111', 'aaa', '。。。', '?', '在吗', '哦', '嗯嗯', 'test'];
  for (const text of vagueExamples) {
    const res = classifyRequest(text, {});
    assert.equal(res.mode, 'lite', `含糊输入「${text}」应走 lite`);
  }
});
