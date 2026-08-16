// skills/index.js —— SKILL 注册表。
//
// 新架构：每个 skill 是一个目录
//   src/skills/{skillId}/
//     ├── skill.json   # 元数据: id, title, topics, toolDefs
//     ├── prompt.md    # 短引导（进 system prompt）
//     └── doc.md       # 详细文档（按需取）
//
// 构建时：build.mjs 调用 loader.js 把 .md 内容内联进 SKILLS 数组
// 运行时：直接用内联后的 SKILLS，无需读文件
//
// 用户自带 SKILL（未来）：形态同内置 { id, title, prompt, doc, topics }，纯文本注入、无执行风险。

// ============================================================
// 内联的 SKILLS 数据（构建时由 loader.js 生成）
// 如果是开发环境，fallback 到空数组，由 loader 动态加载
// ============================================================
let BUILTIN_SKILLS = [];

// 尝试加载内联数据（构建后会有）
// 开发时如果没有内联数据，使用 loader 动态加载
try {
  // 这个 import 会在构建时被替换为实际的内联数据
  // 开发时 fallback 到动态加载
  const nodeProcess = globalThis.process;
  if (typeof nodeProcess !== 'undefined' && nodeProcess.env?.NODE_ENV !== 'production') {
    // Node.js 开发环境：动态加载
    const { loadAllSkills } = await import('./loader.js');
    BUILTIN_SKILLS = loadAllSkills();
  }
} catch {
  // 浏览器环境或构建后：使用下面的内联数据
}

// ============================================================
// 内联 SKILLS 数据 - 构建时替换这个标记
// __INLINED_SKILLS_PLACEHOLDER__
// ============================================================

/**
 * 构建 SKILL 注册表。
 * @param {Array} userSkills 用户自带 SKILL（口子，本期传空数组）
 */
export function buildSkillRegistry(userSkills = []) {
  const extra = Array.isArray(userSkills) ? userSkills.filter(s => s && typeof s === 'object') : [];
  const skills = [...BUILTIN_SKILLS, ...extra];

  return {
    skills,

    /**
     * 各 SKILL 的短引导段，供 buildSystemPrompt 插入。
     * 新格式返回 prompt 字符串；兼容旧格式的 promptLines 数组。
     */
    promptSections() {
      return skills
        .filter(s => s.prompt || (Array.isArray(s.promptLines) && s.promptLines.length))
        .map(s => s.prompt || s.promptLines.join('\n'));
    },

    /**
     * 合并各 SKILL 的 doc 主题，供 get_schema_doc / SCHEMA_DOC 取用。
     * 新格式：doc 是字符串，主题名就是 skill.id
     * 旧格式：doc 是对象 { topicName: content }
     */
    docTopics() {
      const out = {};
      for (const s of skills) {
        if (!s.doc) continue;
        if (typeof s.doc === 'string') {
          // 新格式：doc 是字符串，用 id 和 topics 作为 topic key
          out[s.id] = s.doc;
          for (const topic of Array.isArray(s.topics) ? s.topics : []) {
            if (topic) out[topic] = s.doc;
          }
        } else if (typeof s.doc === 'object') {
          // 旧格式：doc 是对象
          Object.assign(out, s.doc);
        }
      }
      return out;
    },

    /**
     * 能力清单（给将来 list_schema / UI 用）。
     */
    list() {
      return skills.map(s => ({
        id: s.id,
        title: s.title,
        topics: Array.isArray(s.topics) ? s.topics : [],
      }));
    },

    /**
     * 获取所有 skill 的 toolDefs，供 tools.js 合并。
     */
    allToolDefs() {
      const out = {};
      for (const s of skills) {
        if (s.toolDefs && typeof s.toolDefs === 'object') {
          Object.assign(out, s.toolDefs);
        }
      }
      return out;
    },
  };
}

// 仅内置 SKILL 的默认注册表（多数调用点用它；需要合并用户 SKILL 时调 buildSkillRegistry）。
export const builtinSkillRegistry = buildSkillRegistry();

// 导出内置 skills 供测试用
export { BUILTIN_SKILLS };
