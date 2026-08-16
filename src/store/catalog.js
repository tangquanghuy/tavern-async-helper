// store/catalog.js —— 给配置助手 AI 的机器可读自描述（Schema_Catalog）。
//
// 设计见 unit-field-store/design.md §配置助手工具与 SKILL。要点：
//  - buildSchemaCatalog 列出当前所有单元及字段、所有表及列、以及读/写 API 调用形态（Req 13.5 / Property 11）。
//  - 纯投影：单元来自 getUnits()/getUnitReturnFields()（node-safe），库快照由调用方注入（runtime 持有）。
//  - 不内置任何字段语义；只如实罗列结构供 agent 决策（引擎零认知，Req 14）。
import { getUnits, getUnitReturnFields } from '../config/scheme-config.js';
import { createDatabase } from './database.js';

// 读/写 API 形态说明（喂给 agent，减少其对调用形态的记忆负担）。
const API_SHAPES = {
  reader: {
    desc: '橱窗 / 正则注入 HTML 经同源桥读 Tier 0 当轮字段（只读）。',
    calls: [
      "window.top.AcuStage.get(unitId) -> { fields, status, round }",
      "window.top.AcuStage.getField('unitId.字段名') -> 值 | undefined",
      "window.top.AcuStage.list() -> [unitId]",
      "window.top.AcuStage.all() -> { [unitId]: { fields, status } }",
      "监听 window.top 上的 'acu-stage:field-updated' 事件刷新显示",
    ],
  },
  dbReader: {
    desc: 'Tier 2 数据库只读查表（同源桥），做累积统计 / 长期面板。',
    calls: [
      "window.top.AcuStage.db.tables() -> [表名]",
      "window.top.AcuStage.db.select(表名, where?) -> [行]",
      "window.top.AcuStage.db.get(表名, 主键) -> 行 | undefined",
    ],
  },
  writer: {
    desc: '写入只能经「输出模块」配置，不存在运行时写 API（来源恒为某单元字段）。',
    placements: {
      worldbook_entry: 'Tier 1：把某字段写进酒馆原生世界书条目（覆盖/追加），激活权归酒馆。',
      db_table: 'Tier 2：把某次单元产出按行键/列值映射写进数据库表（覆盖/追加）。',
    },
  },
};

// 生成清单。opts.db 为当前库快照（缺省空库）；opts.units 可覆盖单元来源（测试用）。
function buildSchemaCatalog(opts = {}) {
  const units = Array.isArray(opts.units) ? opts.units : getUnits();
  const db = opts.db && typeof opts.db === 'object' ? opts.db : createDatabase();
  const unitList = (Array.isArray(units) ? units : [])
    .filter(u => u && u.id)
    .map(u => ({
      id: u.id,
      name: u.name || u.id,
      enabled: u.enabled !== false,
      trigger: (u.trigger && u.trigger.type) || 'auto',
      fields: getUnitReturnFields(u).map(f => ({ key: f.key, type: f.type })),
      inputs: {
        worldbookEntries: (u.inputs && Array.isArray(u.inputs.worldbookEntries) ? u.inputs.worldbookEntries : [])
          .map(e => ({ bookName: e.bookName, comment: e.comment, label: e.label || '' })),
      },
    }));
  const tablesObj = db.tables && typeof db.tables === 'object' ? db.tables : {};
  const tableList = Object.keys(tablesObj).map(name => {
    const t = tablesObj[name] || {};
    return {
      name,
      primaryKey: t.primaryKey || '',
      columns: (Array.isArray(t.columns) ? t.columns : []).map(c => ({ name: c.name, type: c.type })),
      rowCount: t.rows && typeof t.rows === 'object' ? Object.keys(t.rows).length : 0,
    };
  });
  return { units: unitList, tables: tableList, api: API_SHAPES };
}

export { API_SHAPES, buildSchemaCatalog };
