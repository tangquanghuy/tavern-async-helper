// schemes/blank.js —— 空白方案：结构合法但零内容。
// 新建方案、框架出厂默认都用这份，不带任何玩法样例。
import { structuredCloneSafe } from '../core/utils.js';

const BLANK_FORMAT_FIX_CONFIG = {
  enabled: false,
  bodyTagsText: '',
  thinkingTagsText: '',
  terminalTagsText: '',
  actionTagsText: '',
  beautifyCardTagsText: '',
  bodyExcludeTagsText: '',
  bodyStripOtherTags: true,
};

const BLANK_SCHEME = {
  id: 'blank',
  name: '空白方案',
  units: [],
  currentPreset: '默认',
  presets: {
    '默认': {
      promptStructureVersion: 2,
      head: { role: 'system', content: '' },
      modules: [
        { id: '__worldbook__', name: '世界书资料', enabled: true, kind: 'worldbook', role: 'system', content: '', inputLabel: '' },
        { id: '__body__', name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' },
      ],
      formatPrompt: { role: 'system', content: '' },
      tail: { role: 'assistant', content: '' },
      showWorldbook: false,
    },
  },
  review: {
    enabled: true,
    appendWaitTimeoutMs: 8000,
    waiterTimeoutMs: 120000,
    streamIdleFinalizeMs: 8000,
    beautify: '',
    noteBeautify: '',
    outputs: [],
  },
  database: { tables: [] },
  dataWrites: [],
  dataViews: [],
  worldbookBindings: [],
  formatFix: structuredCloneSafe(BLANK_FORMAT_FIX_CONFIG),
  regexEnabled: true,
  regexes: [],
  worldbook: {
    selectedProfileId: 'default',
    profiles: {
      default: { id: 'default', name: '默认方案', selectedBook: '', activationMode: 'respect_activation', enabledBooks: [], enabledEntries: {} },
    },
    selectedBook: '',
    enabledEntries: {},
  },
  showcaseHtml: '',
};

export { BLANK_SCHEME };
