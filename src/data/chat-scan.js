// data/chat-scan.js —— 近楼聊天文本（命中过滤用，轻量、可缓存）。
function sanitizeChatText(text) {
  return String(text || '')
    .replace(/<update\b[^>]*>[\s\S]*?<\/update>/gi, ' ')
    .replace(/<json_patch\b[^>]*>[\s\S]*?<\/json_patch>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ');
}

function messageToText(message) {
  if (message == null) return '';
  if (typeof message === 'string') return message;
  if (typeof message === 'object') {
    if (typeof message.mes === 'string') return message.mes;
    if (typeof message.message === 'string') return message.message;
    if (typeof message.content === 'string') return message.content;
    try { return JSON.stringify(message); } catch (_) { return String(message); }
  }
  return String(message);
}

function resolveGetChatMessages() {
  const wins = [];
  const add = (w) => { try { if (w && !wins.includes(w)) wins.push(w); } catch (_) {} };
  try { add(typeof window !== 'undefined' ? window : null); } catch (_) {}
  try { add(typeof window !== 'undefined' ? window.parent : null); } catch (_) {}
  try { add(typeof window !== 'undefined' ? window.top : null); } catch (_) {}
  try { add(typeof globalThis !== 'undefined' ? globalThis : null); } catch (_) {}
  for (const w of wins) {
    const th = w && w.TavernHelper;
    if (th && typeof th.getChatMessages === 'function') return th.getChatMessages.bind(th);
    if (w && typeof w.getChatMessages === 'function') return w.getChatMessages.bind(w);
  }
  return null;
}

function createRecentChatTextReader(options = {}) {
  const defaultFloors = Math.max(1, Number(options.defaultFloors) || 5);
  let cacheKey = '';
  let cacheText = '';
  const fetchMessages = typeof options.getChatMessages === 'function'
    ? options.getChatMessages
    : (...args) => {
      const fn = resolveGetChatMessages();
      return fn ? fn(...args) : [];
    };

  return function getRecentChatText(floors = defaultFloors) {
    const n = Math.max(1, Number(floors) || defaultFloors);
    const key = String(n);
    if (key === cacheKey && cacheText !== undefined) return cacheText;
    let messages = [];
    try {
      const raw = fetchMessages(-n) || [];
      messages = Array.isArray(raw) ? raw : [raw];
    } catch (_) {
      messages = [];
    }
    cacheKey = key;
    cacheText = sanitizeChatText(messages.map(messageToText).join('\n'));
    return cacheText;
  };
}

function rowMatchesChat(row, field, chatText) {
  if (!row || typeof row !== 'object') return false;
  const needle = String(row[field] == null ? '' : row[field]).trim();
  if (!needle) return false;
  return String(chatText || '').includes(needle);
}

function filterRowsByHit(rows, field, chatText) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(row => rowMatchesChat(row, field, chatText));
}

export {
  createRecentChatTextReader,
  filterRowsByHit,
  messageToText,
  rowMatchesChat,
  sanitizeChatText,
};
