// node 测试用的 .css 加载钩子：把 .css 当作「导出字符串」的模块，等价 esbuild 的 text loader。
// 仅测试环境用（node --import ./test/css-loader.mjs）；生产构建由 esbuild 的 loader 处理。
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function load(url, context, nextLoad) {
  if (url.endsWith('.css')) {
    const css = await readFile(fileURLToPath(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(css)};` };
  }
  return nextLoad(url, context);
}
