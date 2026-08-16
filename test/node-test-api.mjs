// 纯函数测试入口（ESM）：从 src/test-api.js 导入测试 API。
// 该模块只依赖不触达 DOM/css 的纯函数模块，可在 node 下安全 import。
export { getNodeTestApi } from '../src/test-api.js';
