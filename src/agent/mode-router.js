// 请求路由器（ModeRouter）—— 纯函数、零副作用。
//
// 判定一次用户请求走「轻量单发（lite）」还是「完整工作流（full）」。只依据请求文本与
// 当前方案的只读快照判定，不产生任何副作用（不读 IndexedDB、不调模型、不碰 DOM）。
//
// 设计决策 3（见 design.md）：确定性启发式优先——
//   0. 闲聊 / 非配置意图（问模型身份、打招呼、感谢、无关问题…）    => lite（直接回答，不进工作流）
//   1. 明确结构新增意图（新增/创建/搭建 + 单元/正则/世界书/预设等配置结构） => full
//   2. 只读 / 微调意图（看看 / 检查 / 校验 / 改关键词 / 调阈值 / 改名 / 开关…） => lite（快速通道）
//   3. 新功能 / 整套重做（新增动作 + 功能/系统/方案等）           => full
//   4. 引用现有单元 / 字段且无新增                                 => lite
//   5. 像在做配置但还没说清（帮我 + 配/系统/好感…）               => full（先谈拢）
//   6. 无意义短句 / 无法判定                                      => lite（直接回应，不启动完整工作流）
// lite 需要时可经 ask_user 主动升级为 full（需求 2.5）。
//
// 判定结果含可读 `reason`（供对话流向用户标明当前走的是快速通道还是完整流程，需求 2.6）。
//
// 对外导出：
//   classifyRequest(text, schemeSnapshot) -> { mode:'lite'|'full', reason, confidence }
//   ADD_INTENT_KEYWORDS / FEATURE_TARGET_KEYWORDS / TWEAK_INTENT_KEYWORDS / CHAT_INTENT_PATTERNS（供测试与 UI 复用）
//
// 需求追溯：Requirements 2.1, 2.2, 2.3

// ── 闲聊 / 非配置意图模式（命中 => lite，直接回答不进工作流）──
// 问身份、打招呼、感谢、与配置无关的问题等。
export const CHAT_INTENT_PATTERNS = Object.freeze([
  // 问身份/模型
  /你是谁/, /你是什么/, /你的模型/, /什么模型/, /哪个模型/, /用的.*模型/,
  /你叫什么/, /你的名字/, /介绍.*自己/, /自我介绍/,
  // 打招呼
  /^你好/, /^嗨/, /^hi/i, /^hello/i, /^hey/i, /早上好/, /下午好/, /晚上好/,
  // 感谢/告别
  /^谢谢/, /^感谢/, /^thanks/i, /^thank you/i, /^再见/, /^拜拜/, /^bye/i,
  // 能力询问（不是具体配置需求）
  /你能做什么/, /你会什么/, /你有什么能力/, /怎么用你/, /如何使用/,
  // 与配置无关的问题
  /今天.*天气/, /现在几点/, /什么时间/, /帮我.*翻译/, /写.*代码/, /写.*故事/,
]);

// ── 结构新增动作词（仅命中动作词不等于 full）──
// 必须同时命中下方配置结构名，才算明确结构新增意图。
export const ADD_INTENT_KEYWORDS = Object.freeze([
  '新增', '加一个', '加个', '多加', '添加',
  '做一个', '做个', '新做一个', '搭建', '搭一个', '搭个',
  '建一个', '建个', '新建', '创建', '新造',
  '追踪', '帮我搭', '帮我做', '帮我建',
  '生成一个', '来一个', '弄一个', '接入一个',
]);

// ── 配置结构名（与新增动作词邻近命中 => full）──
// 这里刻意只放“酒馆配置结构 / 异步助手结构”，不放“功能、需求、说明”等泛词。
export const STRUCTURE_TARGET_KEYWORDS = Object.freeze([
  '输出模块', '世界书条目',
  '单元', '模块', '输出', '落点',
  '世界书', '条目',
  '正则', '预设', '副API', '副 API', 'API', '接口',
  '橱窗', '按钮', '面板', '状态栏',
  '数据库', '数据表', '表格', '字段', '存储',
  '工作流', 'workflow', 'SKILL', 'skill', '技能', '工具',
  '变量', 'MVU',
]);

// 新功能 / 整套目标（与新增动作词邻近命中 => full）。
// 用来接住「做个好感系统 / 新增一个功能」这类还没点名单元、但明显要开新配置的话。
export const FEATURE_TARGET_KEYWORDS = Object.freeze([
  '功能', '系统', '整套', '方案', '引擎', '世界引擎',
  '好感', '回合', '战斗', '总结', '状态', '追踪',
]);

// ── 只读 / 微调意图关键词（命中且无结构新增意图 => lite）──
// 表达「只是看看 / 校验 / 调既有参数 / 开关，不新增结构」的动词短语。
export const TWEAK_INTENT_KEYWORDS = Object.freeze([
  '看看', '看一看', '看一下', '看下', '瞧瞧',
  '检查', '校验', '查看', '查一下', '现状', '审查', '复查', '评估',
  '改关键词', '调阈值', '调整阈值', '改名', '重命名', '改个名', '换个名',
  '改一下', '微调', '调一调', '调整',
  '开关', '开启', '关闭', '启用', '禁用', '打开',
]);

// 判断某关键词集合里是否有命中，返回命中的关键词数组。
function collectHits(text, keywords) {
  const hits = [];
  for (const keyword of keywords) {
    if (text.includes(keyword)) hits.push(keyword);
  }
  return hits;
}

function collectNearbyAddHits(text, targets) {
  const hits = [];
  for (const keyword of ADD_INTENT_KEYWORDS) {
    let start = 0;
    while (start < text.length) {
      const idx = text.indexOf(keyword, start);
      if (idx < 0) break;
      // 只看动作词附近的小窗口，避免“前文提到单元，后面随口说做一个”被误判。
      const windowStart = Math.max(0, idx - 4);
      const windowEnd = Math.min(text.length, idx + keyword.length + 22);
      const window = text.slice(windowStart, windowEnd);
      const target = targets.find((name) => window.includes(name));
      if (target) hits.push(`${keyword} -> ${target}`);
      start = idx + keyword.length;
    }
  }
  return [...new Set(hits)];
}

function collectStructureAddHits(text) {
  return collectNearbyAddHits(text, STRUCTURE_TARGET_KEYWORDS);
}

function collectFeatureAddHits(text) {
  return collectNearbyAddHits(text, FEATURE_TARGET_KEYWORDS);
}

function looksLikeConfigRequest(text) {
  const s = String(text || '').trim();
  if (s.length < 6) return false;
  if (/^(哦+|嗯+|啊+|在吗|好的|好|行|可以|test|ok)$/i.test(s)) return false;
  if (/^[0-9a-zA-Z.?？。、，!！\s]+$/.test(s) && s.length < 16) return false;
  const hasVerb = /帮我|想要|希望|能不能|可以帮|请帮|给我|我要|我想/.test(s);
  const hasTopic = /配|配置|方案|系统|功能|世界|引擎|好感|战斗|总结|追踪|面板|提示|状态|单元|正则|预设|世界书/.test(s);
  return hasVerb && hasTopic;
}

// 判断是否匹配闲聊/非配置意图模式
function matchChatIntent(text) {
  for (const pattern of CHAT_INTENT_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

// 从只读方案快照中收集可用于「引用现有结构」判定的名称集合（单元 / 输出的 name、id，
// 以及单元字段名）。仅纳入长度 ≥ 2 的名称，避免单字名与请求文本产生偶然误匹配。
function collectSchemeReferences(text, schemeSnapshot) {
  if (!text || !schemeSnapshot || typeof schemeSnapshot !== 'object') return [];

  const names = new Set();
  const addName = (value) => {
    if (typeof value === 'string' && value.trim().length >= 2) names.add(value.trim());
  };
  const collect = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      addName(item.name);
      addName(item.id);
      if (Array.isArray(item.fields)) {
        for (const field of item.fields) {
          if (typeof field === 'string') addName(field);
          else if (field && typeof field === 'object') addName(field.key || field.name);
        }
      }
    }
  };

  collect(schemeSnapshot.units);
  collect(schemeSnapshot.outputs);

  const hits = [];
  for (const name of names) {
    if (text.includes(name)) hits.push(name);
  }
  return hits;
}

/**
 * 判定一次请求的工作模式。纯函数：只读文本与方案快照，无副作用。
 * @param {string} text 用户请求文本
 * @param {object} [schemeSnapshot] 当前方案的只读快照（可含 units / outputs），仅用于「是否引用现有结构」判定
 * @returns {{ mode:'lite'|'full', reason:string, confidence:'high'|'medium'|'low' }}
 */
export function classifyRequest(text, schemeSnapshot) {
  const normalized = (typeof text === 'string' ? text : '').trim();

  // 0. 闲聊 / 非配置意图 => lite（直接回答，不进工作流相位闸门）
  if (matchChatIntent(normalized)) {
    return {
      mode: 'lite',
      reason: '',  // 闲聊不显示模式判定横幅
      confidence: 'high',
    };
  }

  const addHits = collectStructureAddHits(normalized);
  const featureHits = collectFeatureAddHits(normalized);
  const tweakHits = collectHits(normalized, TWEAK_INTENT_KEYWORDS);
  const refs = collectSchemeReferences(normalized, schemeSnapshot);

  // 1. 明确结构新增意图优先 => full。
  if (addHits.length > 0) {
    return {
      mode: 'full',
      reason: `检测到明确结构新增意图（${addHits.join('、')}），走完整工作流：先谈拢再落地。`,
      confidence: 'high',
    };
  }

  // 1b. 新增动作 + 新功能/整套目标 => full。
  if (featureHits.length > 0) {
    return {
      mode: 'full',
      reason: `检测到新功能意图（${featureHits.join('、')}），走完整工作流：先谈拢再落地。`,
      confidence: 'high',
    };
  }

  // 2. 只读 / 微调意图（且无结构新增）=> lite 快速通道。
  if (tweakHits.length > 0) {
    const refNote = refs.length > 0 ? `，并引用了现有结构（${refs.join('、')}）` : '';
    return {
      mode: 'lite',
      reason: `检测到只读 / 微调意图（${tweakHits.join('、')}）${refNote}，走轻量单发快速通道。`,
      confidence: refs.length > 0 ? 'high' : 'medium',
    };
  }

  // 3. 无明确意图关键词，但引用了现有单元 / 字段 => 按微调处理，偏向 lite。
  if (refs.length > 0) {
    return {
      mode: 'lite',
      reason: `未见明确意图关键词，但请求引用了现有结构（${refs.join('、')}），按微调处理走轻量单发。`,
      confidence: 'low',
    };
  }

  // 4. 像在做新配置但还没点名结构 => full，先谈拢，避免 lite 直接改草稿。
  if (looksLikeConfigRequest(normalized)) {
    return {
      mode: 'full',
      reason: '请求像在做新配置但还不够具体，走完整工作流：先谈拢再落地。',
      confidence: 'medium',
    };
  }

  // 5. 无意义短句 / 无法判定 => lite（直接回应，不启动完整工作流）。
  return {
    mode: 'lite',
    reason: '',
    confidence: 'low',
  };
}
