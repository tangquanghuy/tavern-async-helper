// 注册 .css 加载钩子（Node 22 的 module.register 方式）。测试时 node --import ./test/css-hook.mjs。
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
register('./css-loader.mjs', pathToFileURL('./test/'));
