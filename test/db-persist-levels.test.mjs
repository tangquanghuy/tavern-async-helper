import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, createTable, getRow, writeRow } from '../src/store/database.js';
import {
  DB_CHAT_FIELD, DB_CHAT_OWNER_FIELD, DB_UNDO_FIELD,
  applyChatDatabaseToMessage, applyChatDatabaseToMetadata, applyChatIsolation, applyChatIsolationToWorldbook, assembleWorkingDatabase,
  applyUndoSnapshotToMetadata, buildTipKey, hashDatabaseContent, isolationShouldWaitForMessages, readChatDatabaseFromMessages, readChatDatabaseFromMetadata,
  readUndoSnapshot, saveWorkingDatabase, splitDatabaseByPersistLevel,
} from '../src/store/db-persistence.js';
import { createDbCommitQueue, runDatabaseOutputGroup } from '../src/store/output-sink.js';

function seedDb() {
  let db = createDatabase();
  db = createTable(db, { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] });
  db = createTable(db, { name: 'shared_codex', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }, { name: 'note', type: 'string' }] });
  db = writeRow(db, 'bg_world_meta', 'current', { world_time: '霜月13日 晨' });
  db = writeRow(db, 'shared_codex', '法典', { note: '跨聊天' });
  return db;
}

const defs = [
  { name: 'bg_world_meta', persistLevel: 'chat' },
  { name: 'shared_codex', persistLevel: 'character' },
];

test('默认未声明的表按聊天级拆分', () => {
  const parts = splitDatabaseByPersistLevel(seedDb(), [{ name: 'shared_codex', persistLevel: 'character' }]);
  assert.ok(parts.chat.tables.bg_world_meta);
  assert.equal(parts.character.tables.bg_world_meta, undefined);
  assert.ok(parts.character.tables.shared_codex);
});

test('聊天 metadata 归属不对则读成空库', () => {
  const meta = applyChatDatabaseToMetadata({}, splitDatabaseByPersistLevel(seedDb(), defs).chat, 'chat-a');
  assert.equal(meta[DB_CHAT_OWNER_FIELD], 'chat-a');
  assert.equal(getRow(readChatDatabaseFromMetadata(meta, 'chat-a'), 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(readChatDatabaseFromMetadata(meta, 'chat-b').tables.bg_world_meta, undefined);
});

test('世界书投影里的聊天表，在 metadata 有数据时不当作跨聊天表', () => {
  const assembled = assembleWorkingDatabase(seedDb(), splitDatabaseByPersistLevel(seedDb(), defs).chat, defs);
  assert.deepEqual(assembled.adopted, []);
  assert.equal(assembled.parts.character.tables.bg_world_meta, undefined);
  assert.ok(assembled.parts.character.tables.shared_codex);
  assert.ok(assembled.parts.chat.tables.bg_world_meta);
});

test('旧世界书整库在聊天存档为空时，把聊天级表过继到当前聊天', () => {
  const assembled = assembleWorkingDatabase(seedDb(), createDatabase(), defs);
  assert.deepEqual(assembled.adopted, ['bg_world_meta']);
  assert.equal(getRow(assembled.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(assembled.parts.character.tables.bg_world_meta, undefined);
  assert.ok(assembled.parts.character.tables.shared_codex);
});

test('换聊天时用隔离仓重写世界书聊天表，业务读口仍是世界书', () => {
  const chatA = applyChatDatabaseToMetadata({}, splitDatabaseByPersistLevel(seedDb(), defs).chat, 'chat-a');
  const isolated = applyChatIsolation(seedDb(), chatA, 'chat-a', defs);
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(getRow(isolated.database, 'shared_codex', '法典').note, '跨聊天');
  assert.equal(isolated.database.isolationChatId, 'chat-a');

  const emptyB = applyChatIsolation(isolated.database, { [DB_CHAT_FIELD]: { version: 1, tables: {} }, [DB_CHAT_OWNER_FIELD]: 'chat-b' }, 'chat-b', defs);
  assert.equal(emptyB.database.tables.bg_world_meta, undefined);
  assert.equal(getRow(emptyB.database, 'shared_codex', '法典').note, '跨聊天');
  assert.equal(emptyB.database.isolationChatId, 'chat-b');
});

test('空聊天不建立世界书数据库，只清理旧条目', async () => {
  let saved = 0;
  let deleted = 0;
  const result = await applyChatIsolationToWorldbook({
    bookName: '主世界书',
    chatId: 'chat-new',
    metadata: { [DB_CHAT_FIELD]: { version: 1, tables: {} }, [DB_CHAT_OWNER_FIELD]: 'chat-new' },
    tableDefinitions: defs,
    saveWorldbookDatabase: async () => { saved += 1; return true; },
    deleteWorldbookDatabase: async () => { deleted += 1; return true; },
  });
  assert.equal(saved, 0);
  assert.equal(deleted, 1);
  assert.equal(result.ok, true);
});

test('保存时聊天级进 metadata，并投影整份当前库到世界书', async () => {
  let metadata = {};
  let projected = null;
  const result = await saveWorkingDatabase(seedDb(), {
    bookName: '主世界书',
    chatId: 'chat-a',
    metadata,
    tableDefinitions: defs,
    writeChatMetadata: async (nextMeta) => { metadata = nextMeta; return true; },
    saveWorldbookDatabase: async (_book, db) => { projected = db; return true; },
  });
  assert.ok(metadata[DB_CHAT_FIELD].tables.bg_world_meta);
  assert.equal(metadata[DB_CHAT_FIELD].tables.shared_codex, undefined);
  assert.ok(result.parts.character.tables.shared_codex);
  assert.equal(result.parts.chat.tables.shared_codex, undefined);
  assert.ok(projected.tables.bg_world_meta);
  assert.ok(projected.tables.shared_codex);
  assert.equal(projected.isolationChatId, 'chat-a');
  assert.equal(projected.tipKey, buildTipKey('chat-a', []));
  assert.equal(projected.contentHash, hashDatabaseContent(result.parts.chat));
  assert.equal(result.chatOk, true);
  assert.equal(result.characterOk, true);
});

test('没有主世界书时，聊天级仍只写 metadata', async () => {
  let metadata = {};
  const result = await saveWorkingDatabase(seedDb(), {
    bookName: '',
    chatId: 'chat-a',
    metadata,
    tableDefinitions: defs,
    writeChatMetadata: async (nextMeta) => { metadata = nextMeta; return true; },
  });
  assert.ok(metadata[DB_CHAT_FIELD].tables.bg_world_meta);
  assert.equal(result.chatOk, true);
  assert.equal(result.characterOk, false);
});

test('楼层快照取还在的最后一条，回退后面的楼层会回到更早的库', () => {
  const older = { extra: {} };
  const newer = { extra: {} };
  applyChatDatabaseToMessage(older, splitDatabaseByPersistLevel(seedDb(), defs).chat);
  let later = createDatabase();
  later = createTable(later, { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] });
  later = writeRow(later, 'bg_world_meta', 'current', { world_time: '霜月20日 夜' });
  applyChatDatabaseToMessage(newer, later);
  assert.equal(getRow(readChatDatabaseFromMessages([older, newer]).database, 'bg_world_meta', 'current').world_time, '霜月20日 夜');
  assert.equal(getRow(readChatDatabaseFromMessages([older]).database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
});

test('开分支换了 chatId 仍读楼层快照，不因 metadata 归属对不上而清空', () => {
  const floor = { extra: {} };
  applyChatDatabaseToMessage(floor, splitDatabaseByPersistLevel(seedDb(), defs).chat);
  const parentMeta = applyChatDatabaseToMetadata({}, splitDatabaseByPersistLevel(seedDb(), defs).chat, 'chat-parent');
  const isolated = applyChatIsolation(seedDb(), parentMeta, 'chat-branch', defs, { messages: [floor] });
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(getRow(isolated.database, 'shared_codex', '法典').note, '跨聊天');
});

test('同一楼不同 swipe 各有快照', () => {
  const msg = { swipe_id: 0, extra: {} };
  applyChatDatabaseToMessage(msg, splitDatabaseByPersistLevel(seedDb(), defs).chat);
  msg.swipe_id = 1;
  let other = createDatabase();
  other = createTable(other, { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] });
  other = writeRow(other, 'bg_world_meta', 'current', { world_time: '霜月15日 午' });
  applyChatDatabaseToMessage(msg, other);
  msg.swipe_id = 0;
  assert.equal(getRow(readChatDatabaseFromMessages([msg]).database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  msg.swipe_id = 1;
  assert.equal(getRow(readChatDatabaseFromMessages([msg]).database, 'bg_world_meta', 'current').world_time, '霜月15日 午');
});

test('消息还没拷过来且 metadata 归属对不上时，先不投影空库', async () => {
  const parentMeta = applyChatDatabaseToMetadata({}, splitDatabaseByPersistLevel(seedDb(), defs).chat, 'chat-parent');
  assert.equal(isolationShouldWaitForMessages(parentMeta, 'chat-branch', []), true);
  let saved = 0;
  let deleted = 0;
  const result = await applyChatIsolationToWorldbook({
    bookName: '主世界书',
    chatId: 'chat-branch',
    metadata: parentMeta,
    messages: [],
    tableDefinitions: defs,
    saveWorldbookDatabase: async () => { saved += 1; return true; },
    deleteWorldbookDatabase: async () => { deleted += 1; return true; },
  });
  assert.equal(result.reason, 'messages-not-ready');
  assert.equal(saved, 0);
  assert.equal(deleted, 0);
});

test('保存时同时写下楼层快照', async () => {
  const floor = { extra: {} };
  const result = await saveWorkingDatabase(seedDb(), {
    bookName: '',
    chatId: 'chat-a',
    metadata: {},
    tableDefinitions: defs,
    writeChatFloor: async (chatDb) => {
      applyChatDatabaseToMessage(floor, chatDb);
      return true;
    },
    writeChatMetadata: async () => true,
  });
  assert.equal(result.chatOk, true);
  assert.equal(getRow(readChatDatabaseFromMessages([floor]).database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
});

test('换聊天后未开始的写入不会把旧数据写进新聊天', async () => {
  let memory = seedDb();
  let chatId = 'chat-a';
  let savedMode = '';
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const enqueueDbCommit = createDbCommitQueue();
  const module = {
    id: 'w', enabled: true, source: 'render', sourceUnitId: 'u', placement: 'db_table',
    dbTarget: {
      table: 'bg_world_meta', rowMode: 'single', primaryKeyFrom: 'scope',
      values: [{ column: 'world_time', from: 'world_time' }], writeStrategy: 'overwrite',
    },
  };
  const started = runDatabaseOutputGroup([module], {
    enqueueDbCommit: task => enqueueDbCommit(async () => { await hold; return task(); }),
    getChatId: () => chatId,
    readFields: () => ({ scope: 'current', world_time: '霜月14日 夜' }),
    getDatabase: () => memory,
    setDatabase: db => { memory = db; },
    saveDatabase: async (_book, _db, opts = {}) => {
      savedMode = opts.characterOnly ? 'character-only' : 'full';
      return true;
    },
  });
  chatId = 'chat-b';
  release();
  const result = await started;
  assert.equal(result.reason, 'chat-changed');
  assert.equal(savedMode, 'character-only');
  assert.equal(getRow(memory, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
});

function chatMetaDb(time) {
  let db = createDatabase();
  db = createTable(db, { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] });
  return writeRow(db, 'bg_world_meta', 'current', { world_time: time });
}

function stampWorldbook(db, chatId, messages) {
  const parts = splitDatabaseByPersistLevel(db, defs);
  const next = { ...db };
  next.isolationChatId = chatId;
  next.tipKey = buildTipKey(chatId, messages);
  next.contentHash = hashDatabaseContent(parts.chat);
  return next;
}

test('清空世界书后首次装载不能当成换聊天去 checkout 楼层', () => {
  const floor = { extra: {} };
  applyChatDatabaseToMessage(floor, splitDatabaseByPersistLevel(seedDb(), defs).chat);
  const isolated = applyChatIsolation(createDatabase(), applyChatDatabaseToMetadata({}, splitDatabaseByPersistLevel(seedDb(), defs).chat, 'chat-a'), 'chat-a', defs, {
    messages: [floor],
    reason: 'refresh',
  });
  assert.equal(isolated.move, 'same');
  assert.equal(isolated.action, 'keep');
  assert.equal(isolated.database.tables.bg_world_meta, undefined);
  assert.equal(isolated.syncBackup, true);
});

test('手改清空世界书立刻生效，并要求重写当前尖端备份', () => {
  const floor = { extra: {} };
  applyChatDatabaseToMessage(floor, splitDatabaseByPersistLevel(seedDb(), defs).chat);
  const messages = [floor];
  const emptyLive = stampWorldbook(createDatabase(), 'chat-a', messages);
  const isolated = applyChatIsolation(emptyLive, applyChatDatabaseToMetadata({}, splitDatabaseByPersistLevel(seedDb(), defs).chat, 'chat-a'), 'chat-a', defs, {
    messages,
    reason: 'refresh',
  });
  assert.equal(isolated.action, 'keep');
  assert.equal(isolated.database.tables.bg_world_meta, undefined);
  assert.equal(isolated.syncBackup, true);
});

test('同一尖端刷新不把世界书倒回楼层备份', () => {
  const floor = { extra: {} };
  applyChatDatabaseToMessage(floor, chatMetaDb('霜月13日 晨'));
  const live = stampWorldbook(Object.assign(seedDb(), {
    tables: Object.assign(seedDb().tables, chatMetaDb('霜月20日 夜').tables),
  }), 'chat-a', [floor]);
  live.tables.bg_world_meta = chatMetaDb('霜月20日 夜').tables.bg_world_meta;
  live.contentHash = hashDatabaseContent(splitDatabaseByPersistLevel(live, defs).chat);
  const isolated = applyChatIsolation(live, {}, 'chat-a', defs, { messages: [floor], reason: 'refresh' });
  assert.equal(isolated.action, 'keep');
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '霜月20日 夜');
});

test('删楼后 checkout 新尖端，不看第几次写入', () => {
  const older = { extra: {} };
  const newer = { extra: {} };
  applyChatDatabaseToMessage(older, chatMetaDb('霜月13日 晨'));
  applyChatDatabaseToMessage(newer, chatMetaDb('霜月20日 夜'));
  const live = stampWorldbook(Object.assign(createDatabase(), {
    tables: Object.assign(seedDb().tables, chatMetaDb('霜月20日 夜').tables),
  }), 'chat-a', [older, newer]);
  live.tables.shared_codex = seedDb().tables.shared_codex;
  live.tables.bg_world_meta = chatMetaDb('霜月20日 夜').tables.bg_world_meta;
  const isolated = applyChatIsolation(live, {}, 'chat-a', defs, {
    messages: [older],
    reason: 'checkout-delete',
  });
  assert.equal(isolated.action, 'checkout');
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(getRow(isolated.database, 'shared_codex', '法典').note, '跨聊天');
});

test('swipe 后 checkout 当前侧快照', () => {
  const msg = { swipe_id: 0, extra: {} };
  applyChatDatabaseToMessage(msg, chatMetaDb('霜月13日 晨'));
  msg.swipe_id = 1;
  applyChatDatabaseToMessage(msg, chatMetaDb('霜月15日 午'));
  const live = stampWorldbook(Object.assign(createDatabase(), {
    tables: Object.assign(seedDb().tables, chatMetaDb('霜月15日 午').tables),
  }), 'chat-a', [msg]);
  live.tables.shared_codex = seedDb().tables.shared_codex;
  live.tables.bg_world_meta = chatMetaDb('霜月15日 午').tables.bg_world_meta;
  msg.swipe_id = 0;
  const isolated = applyChatIsolation(live, {}, 'chat-a', defs, {
    messages: [msg],
    reason: 'checkout-swipe',
  });
  assert.equal(isolated.action, 'checkout');
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
});

test('换聊天按 chatId checkout，不拿两边的写入次数互比', () => {
  const floorB = { extra: {} };
  applyChatDatabaseToMessage(floorB, chatMetaDb('聊天B的早晨'));
  const liveA = stampWorldbook(seedDb(), 'chat-a', [{ extra: {} }, { extra: {} }, { extra: {} }]);
  const isolated = applyChatIsolation(liveA, {}, 'chat-b', defs, {
    messages: [floorB],
    reason: 'chat-changed',
  });
  assert.equal(isolated.action, 'chat-switch');
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '聊天B的早晨');
  assert.equal(getRow(isolated.database, 'shared_codex', '法典').note, '跨聊天');
});

test('新楼向前时不把世界书倒回上一楼', () => {
  const older = { extra: {} };
  const newer = { extra: {} };
  applyChatDatabaseToMessage(older, chatMetaDb('霜月13日 晨'));
  const live = stampWorldbook(Object.assign(createDatabase(), {
    tables: Object.assign(seedDb().tables, chatMetaDb('霜月20日 夜').tables),
  }), 'chat-a', [older]);
  live.tables.shared_codex = seedDb().tables.shared_codex;
  live.tables.bg_world_meta = chatMetaDb('霜月20日 夜').tables.bg_world_meta;
  const isolated = applyChatIsolation(live, {}, 'chat-a', defs, {
    messages: [older, newer],
    reason: 'refresh',
  });
  assert.equal(isolated.move, 'forward');
  assert.equal(isolated.action, 'forward');
  assert.equal(getRow(isolated.database, 'bg_world_meta', 'current').world_time, '霜月20日 夜');
  assert.equal(isolated.syncBackup, true);
});

test('世界书与当前尖端快照已对齐则不写回', async () => {
  const floor = { extra: {} };
  const chatDb = splitDatabaseByPersistLevel(seedDb(), defs).chat;
  applyChatDatabaseToMessage(floor, chatDb);
  const live = stampWorldbook(seedDb(), 'chat-a', [floor]);
  let saved = 0;
  let floors = 0;
  const result = await applyChatIsolationToWorldbook({
    bookName: '主世界书',
    chatId: 'chat-a',
    metadata: {},
    messages: [floor],
    tableDefinitions: defs,
    reason: 'refresh',
    loadWorldbookDatabase: async () => live,
    saveWorldbookDatabase: async () => { saved += 1; return true; },
    deleteWorldbookDatabase: async () => { saved += 1; return true; },
    writeChatFloor: async () => { floors += 1; return true; },
  });
  assert.equal(result.action, 'keep');
  assert.equal(result.syncBackup, false);
  assert.equal(saved, 0);
  assert.equal(floors, 0);
});

test('手改世界书后同步会把空库写回当前尖端', async () => {
  const floor = { extra: {} };
  applyChatDatabaseToMessage(floor, splitDatabaseByPersistLevel(seedDb(), defs).chat);
  let projected = seedDb();
  const emptyLive = stampWorldbook(createDatabase(), 'chat-a', [floor]);
  const result = await applyChatIsolationToWorldbook({
    bookName: '主世界书',
    chatId: 'chat-a',
    metadata: {},
    messages: [floor],
    tableDefinitions: defs,
    reason: 'refresh',
    loadWorldbookDatabase: async () => emptyLive,
    saveWorldbookDatabase: async (_book, db) => { projected = db; return true; },
    deleteWorldbookDatabase: async () => { projected = createDatabase(); return true; },
    writeChatFloor: async (chatDb, meta) => {
      applyChatDatabaseToMessage(floor, chatDb, meta);
      return true;
    },
  });
  assert.equal(result.action, 'keep');
  assert.equal(result.syncBackup, true);
  assert.equal(readChatDatabaseFromMessages([floor]).database.tables.bg_world_meta, undefined);
});

test('回滚快照跟着聊天走，换聊天读不到', () => {
  const meta = applyUndoSnapshotToMetadata({}, seedDb(), 'chat-a', true);
  assert.equal(meta[DB_UNDO_FIELD].kind, 'db_undo');
  assert.equal(getRow(readUndoSnapshot(meta, 'chat-a').database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(readUndoSnapshot(meta, 'chat-b').found, false);
  const cleared = applyUndoSnapshotToMetadata(meta, seedDb(), 'chat-a', false);
  assert.equal(cleared[DB_UNDO_FIELD], undefined);
});
