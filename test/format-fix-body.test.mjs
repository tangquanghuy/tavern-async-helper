import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';
import { DEFAULT_FORMAT_FIX_CONFIG } from '../src/config/defaults.js';

const api = getNodeTestApi();

function withFormatFix(patch) {
  api.setTestConfig({
    formatFix: {
      ...DEFAULT_FORMAT_FIX_CONFIG,
      ...(patch && typeof patch === 'object' ? patch : {}),
    },
  });
}

test('默认排除会丢掉 think / 美化卡，并剥掉其余 HTML', () => {
  withFormatFix({});
  const text = [
    '<now_plot>',
    '开头<b>强调</b>',
    '<think>不该出现</think>',
    '<pic>配图</pic>',
    '结尾',
    '</now_plot>',
  ].join('');
  const out = api.getCleanNowPlotText(text);
  assert.equal(out.includes('不该出现'), false);
  assert.equal(out.includes('配图'), false);
  assert.equal(out.includes('<b>'), false);
  assert.match(out, /开头/);
  assert.match(out, /强调/);
  assert.match(out, /结尾/);
});

test('排除列表为空时回退默认列表，思考块整段丢掉', () => {
  withFormatFix({ bodyExcludeTagsText: '', bodyStripOtherTags: false });
  const text = '<now_plot>可见<think>思考</think><b>粗</b></now_plot>';
  assert.equal(api.getCleanNowPlotText(text), '可见<b>粗</b>');

  withFormatFix({ bodyExcludeTagsText: '', bodyStripOtherTags: true });
  assert.equal(api.getCleanNowPlotText(text), '可见粗');
});

test('自定义排除只丢掉指定标签，可保留其它块', () => {
  withFormatFix({
    bodyExcludeTagsText: '<secret></secret>',
    bodyStripOtherTags: false,
  });
  const text = '<now_plot>公开<secret>隐藏</secret><think>思考留下</think></now_plot>';
  const out = api.getCleanNowPlotText(text);
  assert.equal(out.includes('隐藏'), false);
  assert.match(out, /公开/);
  assert.match(out, /思考留下/);
});

test('写了取正文标签但楼里没有成对标签时整楼不算', () => {
  withFormatFix({ bodyTagsText: '<now_plot></now_plot>', bodyExcludeTagsText: '' });
  assert.equal(api.getCleanNowPlotText('没有标签的一段<think>x</think>'), '');
});

test('取正文可写多组，一行一对或一行多对都会并入', () => {
  withFormatFix({
    bodyTagsText: '<now_plot></now_plot>\n<story></story>',
    bodyExcludeTagsText: '',
    bodyStripOtherTags: false,
  });
  assert.match(api.getCleanNowPlotText('<now_plot>甲</now_plot>外<story>乙</story>'), /甲/);
  assert.match(api.getCleanNowPlotText('<now_plot>甲</now_plot>外<story>乙</story>'), /乙/);
  assert.equal(api.getCleanNowPlotText('<now_plot>甲</now_plot>外<story>乙</story>').includes('外'), false);

  withFormatFix({
    bodyTagsText: '<now_plot></now_plot> <story></story>',
    bodyExcludeTagsText: '',
    bodyStripOtherTags: false,
  });
  const oneLine = api.getCleanNowPlotText('<now_plot>甲</now_plot><story>乙</story>');
  assert.match(oneLine, /甲/);
  assert.match(oneLine, /乙/);
});

test('取正文留空时整楼都当正文，只做排除', () => {
  withFormatFix({
    bodyTagsText: '',
    bodyExcludeTagsText: '<think></think>',
    bodyStripOtherTags: false,
  });
  const out = api.getCleanNowPlotText('开头<think>隐</think>结尾<b>粗</b>');
  assert.equal(out.includes('隐'), false);
  assert.match(out, /开头/);
  assert.match(out, /结尾/);
  assert.match(out, /<b>粗<\/b>/);
});

test('stripNarrativeNoise 可传入排除列表，不依赖当前方案', () => {
  const out = api.stripNarrativeNoise('前<think>隐</think>后<b>粗</b>', {
    excludePairs: [{ name: 'think' }],
    stripOtherTags: true,
  });
  assert.equal(out, '前后粗');
});

test('取正文留空且排除留空时，整楼只留故事，思考和变量更新整段丢掉', () => {
  withFormatFix({
    bodyTagsText: '',
    bodyExcludeTagsText: '',
    bodyStripOtherTags: true,
  });
  const text = [
    '<scene_time>2026-03-01T07:35|星期日|朝|晴</scene_time>',
    '<thinking>- 距离上次正文的时空间变化</thinking>',
    '<now_plot>门锁发出咔哒一声轻响。<pic>SFW/叶瞬光/开心1</pic></now_plot>',
    '<summary>【2026-03-01T07:35】离开公寓。</summary>',
    '<update><update_analysis>20 minutes</update_analysis><json_patch>[{"op":"replace"}]</json_patch></update>',
  ].join('\n');
  const out = api.getCleanNowPlotText(text);
  assert.match(out, /门锁发出咔哒一声轻响/);
  assert.equal(out.includes('距离上次正文'), false);
  assert.equal(out.includes('离开公寓'), false);
  assert.equal(out.includes('20 minutes'), false);
  assert.equal(out.includes('json_patch'), false);
  assert.equal(out.includes('SFW/叶瞬光'), false);
  assert.equal(out.includes('2026-03-01T07:35|星期日'), false);
});

test('排除先于取正文：同一标签写在两边时整段丢掉内部，不只剥外壳', () => {
  withFormatFix({
    bodyTagsText: [
      '<thinking></thinking>',
      '<now_plot></now_plot>',
      '<summary></summary>',
      '<update></update>',
      '<scene_time></scene_time>',
    ].join('\n'),
    bodyExcludeTagsText: [
      '<thinking></thinking>',
      '<summary></summary>',
      '<update></update>',
      '<scene_time></scene_time>',
      '<pic></pic>',
    ].join('\n'),
    bodyStripOtherTags: true,
  });
  const text = [
    '<scene_time>2026-03-01T07:35|星期日|朝|晴</scene_time>',
    '<thinking>- 距离上次正文的时空间变化</thinking>',
    '<now_plot>门锁发出咔哒一声轻响。<pic>SFW/叶瞬光/开心1</pic>你低头咬住糖块。</now_plot>',
    '<summary>【2026-03-01T07:35】离开公寓。</summary>',
    '<update><update_analysis>20 minutes</update_analysis><json_patch>[{"op":"replace"}]</json_patch></update>',
  ].join('\n');
  const out = api.getCleanNowPlotText(text);
  assert.match(out, /门锁发出咔哒一声轻响/);
  assert.match(out, /你低头咬住糖块/);
  assert.equal(out.includes('2026-03-01T07:35|星期日'), false);
  assert.equal(out.includes('距离上次正文'), false);
  assert.equal(out.includes('离开公寓'), false);
  assert.equal(out.includes('20 minutes'), false);
  assert.equal(out.includes('json_patch'), false);
  assert.equal(out.includes('SFW/叶瞬光'), false);
});
