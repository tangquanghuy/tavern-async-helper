// store/db-persistence.js —— Tier 2 物理后端。
// 业务读写入口只有角色卡主世界书禁用条目 __acu_field_db__（唯一活库）。
// 楼层 extra / chatMetadata 是时间线快照：删楼、swipe、换聊天时按尖端方向 checkout。
// 跨聊天表只活在世界书，不跟楼层回退。
import { log } from '../core/state.js';
import { deleteEntryByComment, findEntryByComment, upsertEntry } from './worldbook-gateway.js';
import {
  coerceDatabase,
  createDatabase,
  databaseHasRows,
  databaseHasTables,
  listTables,
  mergeDatabases,
  normalizeDatabase,
  pickTables,
  serializeDatabase,
} from './database.js';

const DB_ENTRY_COMMENT = '__acu_field_db__';
const DB_CHAT_FIELD = '__acu_field_db__';
const DB_CHAT_OWNER_FIELD = '__acu_field_db__chatId';
const DB_CHAT_SWIPE_FIELD = '__acu_field_db_by_swipe__';
const DB_UNDO_FIELD = '__acu_field_db_undo__';
const DB_UNDO_KIND = 'db_undo';
const CHAT_CHECKPOINT_KIND = 'chat_checkpoint';
const PERSIST_LEVEL_CHAT = 'chat';
const PERSIST_LEVEL_CHARACTER = 'character';

function normalizePersistLevel(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'character' || raw === 'worldbook' || raw === 'cross_chat' || raw === 'cross-chat') return PERSIST_LEVEL_CHARACTER;
  return PERSIST_LEVEL_CHAT;
}

function tablePersistLevel(name, definitions) {
  const nm = String(name || '').trim();
  const list = Array.isArray(definitions) ? definitions : [];
  const def = list.find(item => item && String(item.name || '').trim() === nm);
  return normalizePersistLevel(def && def.persistLevel);
}

function tableNamesByPersistLevel(db, definitions, level) {
  const want = normalizePersistLevel(level);
  return listTables(db).filter(name => tablePersistLevel(name, definitions) === want);
}

function splitDatabaseByPersistLevel(db, definitions) {
  const src = normalizeDatabase(db);
  const chatNames = tableNamesByPersistLevel(src, definitions, PERSIST_LEVEL_CHAT);
  const characterNames = tableNamesByPersistLevel(src, definitions, PERSIST_LEVEL_CHARACTER);
  return {
    chat: pickTables(src, chatNames),
    character: pickTables(src, characterNames),
  };
}

function adoptLegacyChatTables(worldbookDb, chatDb, definitions) {
  const projected = normalizeDatabase(worldbookDb);
  const chat = normalizeDatabase(chatDb);
  const characterNames = tableNamesByPersistLevel(projected, definitions, PERSIST_LEVEL_CHARACTER);
  const character = pickTables(projected, characterNames);
  if (databaseHasTables(chat)) return { character, chat, adopted: [] };
  const legacyNames = tableNamesByPersistLevel(projected, definitions, PERSIST_LEVEL_CHAT);
  if (!legacyNames.length) return { character, chat, adopted: [] };
  return {
    character,
    chat: pickTables(projected, legacyNames),
    adopted: legacyNames,
  };
}

function buildWorldbookProjection(parts = {}) {
  return mergeDatabases(parts.character, parts.chat);
}

function assembleWorkingDatabase(characterDb, chatDb, definitions) {
  const adopted = adoptLegacyChatTables(characterDb, chatDb, definitions);
  return {
    database: mergeDatabases(adopted.character, adopted.chat),
    adopted: adopted.adopted,
    parts: { character: adopted.character, chat: adopted.chat },
  };
}

function normalizeChatId(value) {
  const id = String(value || '').trim();
  return (!id || id === 'null' || id === 'undefined') ? '' : id;
}

function messageSwipeId(msg) {
  const n = Number(msg && msg.swipe_id);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function readCurrentTip(chatId, messages) {
  const chat = Array.isArray(messages) ? messages : [];
  return {
    chatId: normalizeChatId(chatId),
    length: chat.length,
    swipeId: chat.length ? messageSwipeId(chat[chat.length - 1]) : 0,
  };
}

function buildTipKey(chatId, messages) {
  const tip = readCurrentTip(chatId, messages);
  return `${encodeURIComponent(tip.chatId)}:${tip.length}:${tip.swipeId}`;
}

function parseTipKey(tipKey) {
  const raw = String(tipKey || '').trim();
  if (!raw) return { chatId: '', length: -1, swipeId: 0 };
  const parts = raw.split(':');
  if (parts.length < 3) return { chatId: '', length: -1, swipeId: 0 };
  const swipeRaw = Number(parts.pop());
  const lengthRaw = Number(parts.pop());
  let chatId = '';
  try { chatId = decodeURIComponent(parts.join(':')); }
  catch (_) { chatId = parts.join(':'); }
  return {
    chatId: normalizeChatId(chatId),
    length: Number.isFinite(lengthRaw) ? lengthRaw : -1,
    swipeId: Number.isFinite(swipeRaw) && swipeRaw >= 0 ? Math.floor(swipeRaw) : 0,
  };
}

function hashDatabaseContent(db) {
  const json = serializeDatabase({ version: 1, tables: normalizeDatabase(db).tables });
  let hash = 2166136261;
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stampLiveMeta(db, meta = {}) {
  const next = normalizeDatabase(db);
  const chatId = normalizeChatId(meta.chatId);
  if (chatId) next.isolationChatId = chatId;
  else delete next.isolationChatId;
  const tipKey = String(meta.tipKey || '').trim();
  if (tipKey) next.tipKey = tipKey;
  else delete next.tipKey;
  const contentHash = String(meta.contentHash || '').trim();
  if (contentHash) next.contentHash = contentHash;
  else delete next.contentHash;
  return next;
}

function readChatDatabaseFromMetadata(metadata, chatId) {
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;
  if (!meta) return createDatabase();
  const current = normalizeChatId(chatId);
  const owner = normalizeChatId(meta[DB_CHAT_OWNER_FIELD]);
  if (owner && current && owner !== current) return createDatabase();
  if (owner && !current) return createDatabase();
  return coerceDatabase(meta[DB_CHAT_FIELD]);
}

function unwrapChatCheckpoint(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { found: false, database: createDatabase(), tipKey: '', contentHash: '' };
  }
  if (raw.kind === CHAT_CHECKPOINT_KIND && raw.database != null) {
    const database = coerceDatabase(raw.database);
    return {
      found: true,
      database,
      tipKey: String(raw.tipKey || '').trim(),
      contentHash: String(raw.contentHash || '').trim(),
    };
  }
  if (raw.tables && typeof raw.tables === 'object') {
    return { found: true, database: coerceDatabase(raw), tipKey: '', contentHash: '' };
  }
  return { found: false, database: createDatabase(), tipKey: '', contentHash: '' };
}

function readMessageChatCheckpoint(msg) {
  if (!msg || typeof msg !== 'object') return { found: false, database: createDatabase() };
  const extra = msg.extra && typeof msg.extra === 'object' && !Array.isArray(msg.extra) ? msg.extra : null;
  if (!extra) return { found: false, database: createDatabase() };
  const bySwipe = extra[DB_CHAT_SWIPE_FIELD];
  if (bySwipe && typeof bySwipe === 'object' && !Array.isArray(bySwipe)) {
    const hit = unwrapChatCheckpoint(bySwipe[String(messageSwipeId(msg))]);
    if (hit.found) return hit;
  }
  return unwrapChatCheckpoint(extra[DB_CHAT_FIELD]);
}

function readChatDatabaseFromMessages(messages) {
  const chat = Array.isArray(messages) ? messages : [];
  for (let index = chat.length - 1; index >= 0; index -= 1) {
    const parsed = readMessageChatCheckpoint(chat[index]);
    if (parsed.found) return { found: true, messageIndex: index, database: parsed.database };
  }
  return { found: false, messageIndex: -1, database: createDatabase() };
}

function buildChatCheckpointEnvelope(db, meta = {}) {
  const database = normalizeDatabase(db);
  const envelope = { version: 2, kind: CHAT_CHECKPOINT_KIND, database };
  const tipKey = String(meta.tipKey || '').trim();
  const contentHash = String(meta.contentHash || hashDatabaseContent(database)).trim();
  if (tipKey) envelope.tipKey = tipKey;
  if (contentHash) envelope.contentHash = contentHash;
  return envelope;
}

function applyChatDatabaseToMessage(msg, db, meta = {}) {
  if (!msg || typeof msg !== 'object') return msg;
  const extra = msg.extra && typeof msg.extra === 'object' && !Array.isArray(msg.extra) ? { ...msg.extra } : {};
  const envelope = buildChatCheckpointEnvelope(db, meta);
  extra[DB_CHAT_FIELD] = envelope;
  const swipeMap = extra[DB_CHAT_SWIPE_FIELD] && typeof extra[DB_CHAT_SWIPE_FIELD] === 'object' && !Array.isArray(extra[DB_CHAT_SWIPE_FIELD])
    ? { ...extra[DB_CHAT_SWIPE_FIELD] }
    : {};
  swipeMap[String(messageSwipeId(msg))] = envelope;
  extra[DB_CHAT_SWIPE_FIELD] = swipeMap;
  msg.extra = extra;
  return msg;
}

function wrapUndoSnapshot(db, chatId) {
  return {
    kind: DB_UNDO_KIND,
    chatId: normalizeChatId(chatId),
    savedAt: Date.now(),
    database: normalizeDatabase(db),
  };
}

function readUndoSnapshot(metadata, chatId) {
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;
  const raw = meta && meta[DB_UNDO_FIELD];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.kind !== DB_UNDO_KIND || raw.database == null) {
    return { found: false, database: createDatabase() };
  }
  const owner = normalizeChatId(raw.chatId);
  const current = normalizeChatId(chatId);
  if (owner && current && owner !== current) return { found: false, database: createDatabase() };
  return { found: true, database: coerceDatabase(raw.database), savedAt: Number(raw.savedAt) || 0 };
}

function applyUndoSnapshotToMetadata(metadata, db, chatId, present = true) {
  const next = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...metadata } : {};
  if (!present) {
    delete next[DB_UNDO_FIELD];
    return next;
  }
  next[DB_UNDO_FIELD] = wrapUndoSnapshot(db, chatId);
  return next;
}

function applyChatDatabaseToMetadata(metadata, db, chatId) {
  const next = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...metadata } : {};
  if (!databaseHasTables(db)) {
    delete next[DB_CHAT_FIELD];
    delete next[DB_CHAT_OWNER_FIELD];
    return next;
  }
  next[DB_CHAT_FIELD] = normalizeDatabase(db);
  const id = normalizeChatId(chatId);
  if (id) next[DB_CHAT_OWNER_FIELD] = id;
  else delete next[DB_CHAT_OWNER_FIELD];
  return next;
}

async function loadDatabase(bookName) {
  const nm = String(bookName || '').trim();
  if (!nm) return createDatabase();
  try {
    const entry = await findEntryByComment(nm, DB_ENTRY_COMMENT);
    if (!entry || entry.content == null || String(entry.content).trim() === '') return createDatabase();
    const db = coerceDatabase(String(entry.content));
    if (!db || !db.tables) { log.warn(`[db-persistence] 数据库条目解析为空 (${nm})`); return createDatabase(); }
    return db;
  } catch (e) {
    log.warn(`[db-persistence] 装载数据库失败 (${nm})，降级为空库：`, e);
    return createDatabase();
  }
}

async function saveDatabase(bookName, db) {
  const nm = String(bookName || '').trim();
  if (!nm) { log.warn('[db-persistence] 未配置目标世界书，saveDatabase 跳过'); return false; }
  const json = serializeDatabase(normalizeDatabase(db));
  return upsertEntry(nm, { comment: DB_ENTRY_COMMENT, content: json, disabled: true });
}

async function deleteDatabase(bookName) {
  const nm = String(bookName || '').trim();
  if (!nm) return true;
  try {
    const existing = await findEntryByComment(nm, DB_ENTRY_COMMENT);
    if (!existing) return true;
    return !!(await deleteEntryByComment(nm, DB_ENTRY_COMMENT));
  } catch (e) {
    log.warn(`[db-persistence] 删除空数据库条目失败 (${nm})：`, e);
    return false;
  }
}

function stampIsolationChatId(db, chatId) {
  const prev = normalizeDatabase(db);
  return stampLiveMeta(prev, {
    chatId,
    tipKey: prev.tipKey,
    contentHash: prev.contentHash,
  });
}

function inferIsolationReason(worldbook, metadata, chatId, options = {}) {
  if (options.reason) return options.reason;
  const current = normalizeChatId(chatId);
  const stamp = normalizeChatId(worldbook && worldbook.isolationChatId);
  const owner = normalizeChatId(metadata && metadata[DB_CHAT_OWNER_FIELD]);
  if (stamp && current && stamp !== current) return 'chat-changed';
  if (!stamp && owner && current && owner !== current) return 'chat-changed';
  return 'refresh';
}

function classifyTipMove(stored, current, reason) {
  if (reason === 'checkout-delete') return 'backward';
  if (reason === 'checkout-swipe') return 'swipe';
  if (reason === 'chat-changed') return 'chat-switch';
  if (stored.chatId && current.chatId && stored.chatId !== current.chatId) return 'chat-switch';
  if (stored.length >= 0 && current.length < stored.length) return 'backward';
  if (stored.length >= 0 && current.length > stored.length) return 'forward';
  if (stored.length >= 0 && current.length === stored.length && stored.swipeId !== current.swipeId) return 'swipe';
  return 'same';
}

function metadataHasIsolationSlot(metadata) {
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;
  if (!meta) return false;
  return Object.prototype.hasOwnProperty.call(meta, DB_CHAT_FIELD)
    || Object.prototype.hasOwnProperty.call(meta, DB_CHAT_OWNER_FIELD);
}

function isolationShouldWaitForMessages(metadata, chatId, messages) {
  if (Array.isArray(messages) && messages.length) return false;
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;
  if (!meta || !metadataHasIsolationSlot(meta)) return false;
  const owner = normalizeChatId(meta[DB_CHAT_OWNER_FIELD]);
  const current = normalizeChatId(chatId);
  return !!(owner && current && owner !== current);
}

function applyChatIsolation(worldbookDb, metadata, chatId, definitions, options = {}) {
  const worldbook = normalizeDatabase(worldbookDb);
  const messages = options && options.messages;
  const current = normalizeChatId(chatId);
  const character = pickTables(worldbook, tableNamesByPersistLevel(worldbook, definitions, PERSIST_LEVEL_CHARACTER));
  const worldbookChat = pickTables(worldbook, tableNamesByPersistLevel(worldbook, definitions, PERSIST_LEVEL_CHAT));
  const isolation = readChatDatabaseFromMetadata(metadata, current);
  const floorLatest = readChatDatabaseFromMessages(messages);
  const lastMessage = Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null;
  const floorTip = lastMessage ? readMessageChatCheckpoint(lastMessage) : { found: false, database: createDatabase(), tipKey: '', contentHash: '' };
  const tip = readCurrentTip(current, messages);
  const tipKey = buildTipKey(current, messages);
  const storedTip = worldbook.tipKey
    ? parseTipKey(worldbook.tipKey)
    : { chatId: normalizeChatId(worldbook.isolationChatId), length: -1, swipeId: 0 };
  const reason = inferIsolationReason(worldbook, metadata, current, options);
  const move = classifyTipMove(storedTip, tip, reason);

  const checkoutChat = (preferTipFloor) => {
    if (preferTipFloor && floorTip.found) return floorTip.database;
    if (floorLatest.found) return floorLatest.database;
    if (databaseHasTables(isolation)) return isolation;
    return createDatabase();
  };

  let chat;
  let adopted = [];
  let action = 'keep';
  if (move === 'chat-switch' || move === 'backward' || move === 'swipe') {
    action = move === 'chat-switch' ? 'chat-switch' : 'checkout';
    chat = checkoutChat(move === 'swipe');
  } else if (move === 'forward') {
    action = 'forward';
    chat = worldbookChat;
  } else {
    action = 'keep';
    chat = worldbookChat;
    if (!worldbook.tipKey && !worldbook.isolationChatId && !metadataHasIsolationSlot(metadata)) {
      adopted = tableNamesByPersistLevel(worldbookChat, definitions, PERSIST_LEVEL_CHAT);
    }
  }

  const contentHash = hashDatabaseContent(chat);
  const storedHash = String(worldbook.contentHash || '').trim();
  const referenceFloor = (move === 'swipe' && floorTip.found) ? floorTip : floorLatest;
  const floorHash = referenceFloor.found
    ? String(referenceFloor.contentHash || hashDatabaseContent(referenceFloor.database))
    : '';
  const stampMissing = !worldbook.tipKey;
  const hashDirty = !storedHash || storedHash !== contentHash;
  const hasTipMessage = Array.isArray(messages) && messages.length > 0;
  const floorDirty = hasTipMessage && (!referenceFloor.found || floorHash !== contentHash);
  let syncBackup = false;
  if (action === 'keep' || action === 'forward') {
    syncBackup = hashDirty || floorDirty || stampMissing;
  } else if (hasTipMessage && !floorTip.found && !floorLatest.found) {
    syncBackup = true;
  }

  return {
    database: stampLiveMeta(mergeDatabases(character, chat), { chatId: current, tipKey, contentHash }),
    adopted,
    parts: { character, chat },
    action,
    move,
    reason,
    tipKey,
    contentHash,
    syncBackup,
  };
}

async function loadWorkingDatabase({ bookName = '', tableDefinitions = [] } = {}) {
  const database = await loadDatabase(bookName);
  return {
    database,
    source: 'worldbook',
    adopted: [],
    parts: splitDatabaseByPersistLevel(database, tableDefinitions),
  };
}

async function applyChatIsolationToWorldbook({
  bookName = '',
  chatId = '',
  metadata = null,
  messages = [],
  waitForMessages = true,
  tableDefinitions = [],
  reason,
  loadWorldbookDatabase = loadDatabase,
  saveWorldbookDatabase = saveDatabase,
  deleteWorldbookDatabase = deleteDatabase,
  writeChatFloor,
  writeChatMetadata,
} = {}) {
  if (waitForMessages !== false && isolationShouldWaitForMessages(metadata, chatId, messages)) {
    return {
      ok: true,
      skipped: true,
      reason: 'messages-not-ready',
      database: createDatabase(),
      adopted: [],
      parts: { character: createDatabase(), chat: createDatabase() },
    };
  }
  const worldbookDb = await loadWorldbookDatabase(bookName);
  const isolated = applyChatIsolation(worldbookDb, metadata, chatId, tableDefinitions, { messages, reason });
  const shouldWriteWorldbook = isolated.action !== 'keep' || isolated.syncBackup;
  let ok = true;
  if (isolated.syncBackup) {
    const backupMeta = { tipKey: isolated.tipKey, contentHash: isolated.contentHash };
    if (typeof writeChatFloor === 'function') {
      try {
        if (await writeChatFloor(isolated.parts.chat, backupMeta) === false) ok = false;
      } catch (e) {
        log.warn('[db-persistence] 同步楼层快照失败：', e);
        ok = false;
      }
    }
    if (typeof writeChatMetadata === 'function') {
      try {
        const nextMeta = applyChatDatabaseToMetadata(metadata, isolated.parts.chat, chatId);
        if (await writeChatMetadata(nextMeta, isolated.parts.chat, chatId) === false) ok = false;
      } catch (e) {
        log.warn('[db-persistence] 同步聊天 metadata 快照失败：', e);
        ok = false;
      }
    }
  }
  if (!shouldWriteWorldbook) {
    return { ok, skipped: true, reason: isolated.reason || 'aligned', ...isolated };
  }
  if (!bookName) {
    if (databaseHasRows(isolated.database)) {
      log.warn('[db-persistence] 没有主世界书，隔离结果只留在内存');
      ok = false;
    }
    return { ok, skipped: true, reason: databaseHasRows(isolated.database) ? 'no-book' : 'empty', ...isolated };
  }
  try {
    if (databaseHasRows(isolated.database)) {
      ok = await saveWorldbookDatabase(bookName, isolated.database) !== false && ok;
    } else {
      ok = await deleteWorldbookDatabase(bookName) !== false && ok;
    }
  } catch (e) {
    log.warn('[db-persistence] 同步世界书活库失败：', e);
    ok = false;
  }
  return { ok, ...isolated };
}

async function saveWorkingDatabase(db, {
  bookName = '',
  chatId = '',
  metadata = null,
  messages = [],
  tableDefinitions = [],
  characterOnly = false,
  writeChatMetadata,
  writeChatFloor,
  saveWorldbookDatabase = saveDatabase,
  deleteWorldbookDatabase = deleteDatabase,
} = {}) {
  const parts = splitDatabaseByPersistLevel(db, tableDefinitions);
  const tipKey = buildTipKey(chatId, messages);
  const contentHash = hashDatabaseContent(parts.chat);
  const backupMeta = { tipKey, contentHash };
  let worldbookOk = true;
  let chatOk = true;
  if (!characterOnly) {
    if (typeof writeChatFloor === 'function') {
      try {
        if (await writeChatFloor(parts.chat, backupMeta) === false) chatOk = false;
      } catch (e) {
        log.warn('[db-persistence] 回写楼层数据库快照失败：', e);
        chatOk = false;
      }
    }
    if (typeof writeChatMetadata === 'function') {
      const nextMeta = applyChatDatabaseToMetadata(metadata, parts.chat, chatId);
      try { chatOk = await writeChatMetadata(nextMeta, parts.chat, chatId) !== false && chatOk; }
      catch (e) {
        log.warn('[db-persistence] 回写聊天级数据库失败：', e);
        chatOk = false;
      }
    } else if (!writeChatFloor && databaseHasTables(parts.chat)) {
      log.warn('[db-persistence] 无聊天存档接口，聊天级表只保留在内存');
      chatOk = false;
    }
  }
  let projected;
  if (characterOnly) {
    const existing = bookName ? await loadDatabase(bookName) : createDatabase();
    projected = stampLiveMeta(mergeDatabases(existing, parts.character), {
      chatId: existing.isolationChatId || chatId,
      tipKey: existing.tipKey,
      contentHash: existing.contentHash,
    });
  } else {
    projected = stampLiveMeta(buildWorldbookProjection(parts), { chatId, tipKey, contentHash });
  }
  if (bookName) {
    try {
      worldbookOk = databaseHasRows(projected)
        ? await saveWorldbookDatabase(bookName, projected)
        : await deleteWorldbookDatabase(bookName);
    } catch (e) {
      log.warn('[db-persistence] 投影数据库到世界书失败：', e);
      worldbookOk = false;
    }
  } else if (databaseHasRows(projected)) {
    log.warn('[db-persistence] 没有主世界书，当前库只留在聊天/内存，未投影到世界书');
    worldbookOk = !databaseHasRows(parts.character);
  }
  return { ok: worldbookOk && chatOk, characterOk: worldbookOk, chatOk, parts, projected };
}

export {
  DB_ENTRY_COMMENT,
  DB_CHAT_FIELD,
  DB_CHAT_OWNER_FIELD,
  DB_CHAT_SWIPE_FIELD,
  DB_UNDO_FIELD,
  PERSIST_LEVEL_CHAT,
  PERSIST_LEVEL_CHARACTER,
  normalizePersistLevel,
  tablePersistLevel,
  splitDatabaseByPersistLevel,
  adoptLegacyChatTables,
  assembleWorkingDatabase,
  buildWorldbookProjection,
  normalizeChatId,
  buildTipKey,
  parseTipKey,
  hashDatabaseContent,
  classifyTipMove,
  readChatDatabaseFromMetadata,
  readChatDatabaseFromMessages,
  readMessageChatCheckpoint,
  applyChatDatabaseToMessage,
  applyChatDatabaseToMetadata,
  readUndoSnapshot,
  applyUndoSnapshotToMetadata,
  loadDatabase,
  saveDatabase,
  deleteDatabase,
  loadWorkingDatabase,
  isolationShouldWaitForMessages,
  applyChatIsolation,
  applyChatIsolationToWorldbook,
  saveWorkingDatabase,
};
