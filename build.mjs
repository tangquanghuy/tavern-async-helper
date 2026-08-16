// 构建脚本：把 src/ 下的模块化源码打包成单文件 IIFE 交付物 dist/异步助手.js
// 交付约束：单文件、无外部依赖（jQuery 由酒馆环境提供）、IIFE 立即执行。
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');

// ============================================================
// Skill 加载：从目录结构读取 skill.json + prompt.md + doc.md
// ============================================================
function loadSkillsFromDirs() {
  const skillsDir = resolve(__dirname, 'src/skills');
  const skills = [];

  const entries = readdirSync(skillsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;

    const skillDir = join(skillsDir, entry.name);
    const skillJsonPath = join(skillDir, 'skill.json');

    if (!existsSync(skillJsonPath)) continue;

    try {
      const skillJson = JSON.parse(readFileSync(skillJsonPath, 'utf-8'));

      // 读取 prompt.md
      const promptMdPath = join(skillDir, 'prompt.md');
      const prompt = existsSync(promptMdPath) ? readFileSync(promptMdPath, 'utf-8').trim() : '';

      // 读取 doc.md
      const docMdPath = join(skillDir, 'doc.md');
      const doc = existsSync(docMdPath) ? readFileSync(docMdPath, 'utf-8').trim() : '';

      skills.push({
        id: skillJson.id,
        title: skillJson.title,
        topics: skillJson.topics || [],
        prompt,
        doc,
        toolDefs: skillJson.toolDefs || {},
      });
    } catch (err) {
      console.warn(`[build] Failed to load skill from ${skillDir}:`, err.message);
    }
  }

  return skills;
}

// ============================================================
// esbuild 插件：替换 index.js 中的 BUILTIN_SKILLS
// ============================================================
const skillInlinePlugin = {
  name: 'skill-inline',
  setup(build) {
    build.onLoad({ filter: /src[\\/]skills[\\/]index\.js$/ }, async (args) => {
      let contents = readFileSync(args.path, 'utf-8');

      // 加载所有 skill
      const skills = loadSkillsFromDirs();
      console.log(`[build] Loaded ${skills.length} skills:`, skills.map(s => s.id).join(', '));

      // 生成内联代码
      const escapeTemplate = (str) => str
        .replace(/\\/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\$\{/g, '\\${');

      const skillsCode = skills.map(skill => `{
  id: ${JSON.stringify(skill.id)},
  title: ${JSON.stringify(skill.title)},
  topics: ${JSON.stringify(skill.topics)},
  prompt: \`${escapeTemplate(skill.prompt)}\`,
  doc: \`${escapeTemplate(skill.doc)}\`,
  toolDefs: ${JSON.stringify(skill.toolDefs, null, 2)},
}`).join(',\n');

      // 替换 BUILTIN_SKILLS 初始化
      contents = contents.replace(
        /let BUILTIN_SKILLS = \[\];/,
        `let BUILTIN_SKILLS = [\n${skillsCode}\n];`
      );

      // 移除动态加载代码块（构建后不需要）
      contents = contents.replace(
        /\/\/ 尝试加载内联数据[\s\S]*?catch \{[\s\S]*?\}/,
        '// Skills inlined at build time'
      );

      return { contents, loader: 'js' };
    });
  },
};

const outfile = resolve(__dirname, 'dist/异步助手.js');
const options = {
  entryPoints: [resolve(__dirname, 'src/main.js')],
  outfile,
  bundle: true,
  format: 'iife',          // 立即执行函数，贴进酒馆即运行
  target: 'es2020',
  charset: 'utf8',         // 保留中文，不转义成 \uXXXX
  loader: { '.css': 'text' }, // panel.css 作为字符串打包进产物（注入成 <style>）
  minify: !watch,          // 制品压缩；watch 保持可读便于对照
  legalComments: 'none',
  banner: { js: '/* 异步助手 —— 由 src/ 模块化源码打包生成，请勿直接编辑本文件。源码见 异步助手-project/src/ */' },
  logLevel: 'info',
  plugins: [skillInlinePlugin],  // 内联 skill markdown 文件
};

function formatSize(bytes) {
  return `${(bytes / 1024).toFixed(1)}kb`;
}

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[build] watching src/ ...');
} else {
  await esbuild.build(options);
  const size = statSync(outfile).size;
  console.log(`[build] done -> dist/异步助手.js (${formatSize(size)})`);
}
