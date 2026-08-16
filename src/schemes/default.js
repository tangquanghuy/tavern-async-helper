// schemes/default.js —— 框架出厂默认：空白方案 + 仅一条通用的点单标记隐藏。
// 玩法样例（通用示例）在 示例方案/ 里，不进框架。
import { structuredCloneSafe } from '../core/utils.js';
import { BLANK_SCHEME } from './blank.js';

const SCRIPT_ID = 'acu_waiter';
const ORDER_REGEX_NAME = `${SCRIPT_ID}_order_mask`;
const REVIEW_BEAUTIFY_REGEX_NAME = `${SCRIPT_ID}_review_beautify`;
const NOTE_BEAUTIFY_REGEX_NAME = `${SCRIPT_ID}_note_beautify`;
const LIVE_REVIEW_PROMPT_STRIP_REGEX_NAME = `${SCRIPT_ID}_live_review_prompt_strip`;
const LIVE_REVIEW_BEAUTIFY_REGEX_NAME = `${SCRIPT_ID}_live_review_beautify`;
const ACU_STAGE_PROMPT_STRIP_REGEX_NAME = `${SCRIPT_ID}_acu_stage_prompt_strip`;
const ACU_STAGE_BEAUTIFY_REGEX_NAME = `${SCRIPT_ID}_acu_stage_beautify`;
const REVIEW_TAG = 'acu_review';
const NOTE_TAG = 'acu_note';
const LIVE_REVIEW_SHELL_TAG = 'acu-review';
const ACU_STAGE_TAG = 'acu-stage';
const ORDER_FIND = '/【点单[：:][^】]*】/g';
const REVIEW_FIND_CAP = `/<${REVIEW_TAG}>([\\s\\S]*?)<\\/${REVIEW_TAG}>/g`;
const NOTE_FIND_CAP = `/<${NOTE_TAG}>([\\s\\S]*?)<\\/${NOTE_TAG}>/g`;
const LIVE_REVIEW_FIND = `/<${LIVE_REVIEW_SHELL_TAG}\\s+id="[^"]+"(?:\\s+mode="[^"]*")?\\s*>[\\s\\S]*?<\\/${LIVE_REVIEW_SHELL_TAG}>/g`;
const LIVE_REVIEW_FIND_CAP = `/<${LIVE_REVIEW_SHELL_TAG}\\s+id="([^"]+)"(?:\\s+mode="([^"]*)")?\\s*>([\\s\\S]*?)<\\/${LIVE_REVIEW_SHELL_TAG}>/g`;
const ACU_STAGE_FIND = `/<${ACU_STAGE_TAG}\\s+id="[^"]+"(?:\\s+subscribe="[^"]*")?\\s*>[\\s\\S]*?<\\/${ACU_STAGE_TAG}>/g`;
const ACU_STAGE_FIND_CAP = `/<${ACU_STAGE_TAG}\\s+id="([^"]+)"(?:\\s+subscribe="([^"]*)")?\\s*>([\\s\\S]*?)<\\/${ACU_STAGE_TAG}>/g`;

function makeRegexCard(id, name, find, replace, opt) {
  return {
    id, scriptName: name, findRegex: find, replaceString: replace, trimStrings: [],
    placement: opt.placement || [2], disabled: !!opt.disabled,
    markdownOnly: !!opt.display, promptOnly: !!opt.prompt, runOnEdit: true,
    substituteRegex: 0, minDepth: 0, maxDepth: 30, builtin: true,
  };
}

const DEFAULT_UNITS = [];
const DEFAULT_OUTPUTS = [];
const DEFAULT_REGEXES = [
  makeRegexCard(ORDER_REGEX_NAME, '点单标记隐藏', ORDER_FIND, '', { display: true, prompt: true }),
];

const DEFAULT_SCHEME = structuredCloneSafe(BLANK_SCHEME);
DEFAULT_SCHEME.id = 'default';
DEFAULT_SCHEME.name = '默认方案';
DEFAULT_SCHEME.regexes = structuredCloneSafe(DEFAULT_REGEXES);

export {
  DEFAULT_UNITS, DEFAULT_OUTPUTS, DEFAULT_REGEXES, DEFAULT_SCHEME,
  ORDER_REGEX_NAME, REVIEW_BEAUTIFY_REGEX_NAME, NOTE_BEAUTIFY_REGEX_NAME,
  LIVE_REVIEW_PROMPT_STRIP_REGEX_NAME, LIVE_REVIEW_BEAUTIFY_REGEX_NAME,
  ACU_STAGE_PROMPT_STRIP_REGEX_NAME, ACU_STAGE_BEAUTIFY_REGEX_NAME,
  REVIEW_FIND_CAP, NOTE_FIND_CAP, LIVE_REVIEW_FIND, LIVE_REVIEW_FIND_CAP,
  ACU_STAGE_FIND, ACU_STAGE_FIND_CAP, REVIEW_TAG, NOTE_TAG, LIVE_REVIEW_SHELL_TAG, ACU_STAGE_TAG,
};
