// agent/spec-preview.js —— 配置助手只读预览（正则 / 正文抽取 / selectEjs 引用），纯函数。

const SELECT_EJS_REF_RE = /getWorldInfo\s*\(\s*(['"])([^'"]+)\1(?:\s*,\s*(['"])([^'"]+)\3)?\s*\)/g;

export function compileFindRegex(findRegex) {
  const s = String(findRegex || '').trim();
  if (!s) return { error: '缺少 findRegex' };
  const wrapped = s.match(/^\/([\s\S]*)\/([a-z]*)$/i);
  try {
    if (wrapped) return { regex: new RegExp(wrapped[1], wrapped[2] || '') };
    return { regex: new RegExp(s, 'g') };
  } catch (e) {
    return { error: (e && e.message) || String(e) };
  }
}

export function previewRegex(args = {}, limit = 8) {
  const compiled = compileFindRegex(args.findRegex);
  if (compiled.error) return { ok: false, isError: true, error: compiled.error };
  const sample = String(args.sample || '');
  const replaceString = typeof args.replaceString === 'string' ? args.replaceString : '';
  const flags = compiled.regex.flags.includes('g') ? compiled.regex.flags : `${compiled.regex.flags}g`;
  const global = new RegExp(compiled.regex.source, flags);
  const matches = [];
  let m;
  while ((m = global.exec(sample)) && matches.length < limit) {
    let replaced = '';
    try {
      replaced = m[0].replace(new RegExp(compiled.regex.source, compiled.regex.flags.replace('g', '')), replaceString);
    } catch (_) {
      replaced = replaceString;
    }
    matches.push({ index: m.index, match: m[0], replaced });
    if (!m[0]) break;
  }
  return {
    ok: true,
    matchCount: matches.length,
    matches,
    truncated: matches.length >= limit,
  };
}

function parseTagNames(text) {
  return String(text || '')
    .split(/\n+/)
    .map((line) => {
      const m = String(line || '').match(/<\s*([A-Za-z0-9_-]+)\b/);
      return m ? m[1] : '';
    })
    .filter(Boolean);
}

function extractTagged(sample, tagName) {
  const re = new RegExp(`<\\s*${tagName}\\b[^>]*>([\\s\\S]*?)<\\s*/\\s*${tagName}\\s*>`, 'gi');
  const parts = [];
  let m;
  while ((m = re.exec(sample))) parts.push(m[1]);
  return parts;
}

function stripTagged(text, tagNames) {
  let out = String(text || '');
  for (const name of tagNames) {
    out = out.replace(new RegExp(`<\\s*${name}\\b[^>]*>[\\s\\S]*?<\\s*/\\s*${name}\\s*>`, 'gi'), '');
  }
  return out;
}

export function previewFormatFix(formatFix, sample) {
  const ff = formatFix && typeof formatFix === 'object' && !Array.isArray(formatFix) ? formatFix : {};
  const source = String(sample || '');
  if (ff.enabled === false) {
    return { ok: true, enabled: false, matched: true, body: source, usedTags: [], note: '正文抽取已关闭，整段样例都会进 body 槽' };
  }
  const bodyTags = parseTagNames(ff.bodyTagsText);
  const exclude = parseTagNames(ff.bodyExcludeTagsText);
  let body = source;
  const usedTags = [];
  if (bodyTags.length) {
    const chunks = [];
    for (const tag of bodyTags) {
      const parts = extractTagged(source, tag);
      if (parts.length) usedTags.push(tag);
      chunks.push(...parts);
    }
    if (!chunks.length) {
      return { ok: true, enabled: true, matched: false, body: '', usedTags: [], note: '样例里没有配置的取正文标签' };
    }
    body = chunks.join('\n');
  }
  if (exclude.length) body = stripTagged(body, exclude);
  const trimmed = body.trim();
  return { ok: true, enabled: true, matched: true, body: trimmed, usedTags, length: trimmed.length };
}

export function parseSelectEjsRefs(script) {
  const refs = [];
  const re = new RegExp(SELECT_EJS_REF_RE.source, 'g');
  let m;
  while ((m = re.exec(String(script || '')))) {
    if (m[4]) refs.push({ book: m[2], entry: m[4] });
    else refs.push({ entry: m[2] });
  }
  return refs;
}

export function clipWorldbookContent(content, full, max = 500) {
  const text = String(content == null ? '' : content);
  if (full === true || text.length <= max) {
    return { content: text, excerpted: false, contentLength: text.length };
  }
  return {
    content: `${text.slice(0, max)}\n（已截断，需要全文时传 full=true）`,
    excerpted: true,
    contentLength: text.length,
  };
}

export function buildAppliedWriteback(ws, draft, now = Date.now()) {
  const units = Array.isArray(draft && draft.units) ? draft.units.map((u) => u && (u.name || u.id)).filter(Boolean) : [];
  const outputs = draft && draft.review && Array.isArray(draft.review.outputs)
    ? draft.review.outputs.map((o) => o && (o.name || o.id)).filter(Boolean)
    : [];
  const reqs = ws && ws.artifacts && ws.artifacts.requirements && Array.isArray(ws.artifacts.requirements.items)
    ? ws.artifacts.requirements.items.map((item) => item.id).filter(Boolean)
    : [];
  const tasks = ws && ws.artifacts && ws.artifacts.tasks && Array.isArray(ws.artifacts.tasks.items)
    ? ws.artifacts.tasks.items.filter((item) => item && item.status === 'done').map((item) => item.id)
    : [];
  const when = new Date(now).toISOString().slice(0, 16).replace('T', ' ');
  return [
    `落地时间：${when}`,
    ws && ws.backupSchemeName ? `备份：${ws.backupSchemeName}` : '',
    units.length ? `单元：${units.join('、')}` : '',
    outputs.length ? `聊天输出：${outputs.join('、')}` : '',
    reqs.length ? `对照需求：${reqs.join('、')}` : '',
    tasks.length ? `已完成任务：${tasks.join('、')}` : '',
  ].filter(Boolean).join('\n');
}

export function mergeWritebackContent(existing, block) {
  const prev = String(existing || '').trim();
  const next = String(block || '').trim();
  if (!next) return prev;
  if (!prev) return `## 落地回写\n${next}`;
  if (/## 落地回写/.test(prev)) return prev.replace(/## 落地回写[\s\S]*$/, `## 落地回写\n${next}`);
  return `${prev}\n\n## 落地回写\n${next}`;
}
