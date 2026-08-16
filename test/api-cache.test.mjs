import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCRIPT_ID } from '../src/core/env.js';
import { getNodeTestApi } from '../src/test-api.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(String(key), String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

function withPersistence(run) {
  const prevGet = Object.prototype.hasOwnProperty.call(globalThis, 'getVariables') ? globalThis.getVariables : undefined;
  const prevSet = Object.prototype.hasOwnProperty.call(globalThis, 'replaceVariables') ? globalThis.replaceVariables : undefined;
  const prevStore = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage') ? globalThis.localStorage : undefined;
  const script = {};
  const store = memoryStorage();
  globalThis.getVariables = () => script;
  globalThis.replaceVariables = vars => {
    const copy = JSON.parse(JSON.stringify(vars || {}));
    for (const key of Object.keys(script)) delete script[key];
    Object.assign(script, copy);
  };
  globalThis.localStorage = store;
  const api = getNodeTestApi();
  try {
    return run({ api, script, store });
  } finally {
    api.setTestConfig({});
    if (prevGet === undefined) delete globalThis.getVariables;
    else globalThis.getVariables = prevGet;
    if (prevSet === undefined) delete globalThis.replaceVariables;
    else globalThis.replaceVariables = prevSet;
    if (prevStore === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStore;
  }
}

test('saveConfig 把连接写入浏览器缓存并从脚本变量剔除', () => {
  withPersistence(({ api, script, store }) => {
    api.setTestConfig({
      apiPool: [{ id: 'api_primary', name: '哈基米', enabled: true, source: 'custom', url: 'https://gcli.example/v1', key: 'sk-live', model: 'gemini' }],
    });
    api.saveConfig();
    const scriptSaved = script[SCRIPT_ID];
    assert.equal(scriptSaved.api, undefined);
    assert.equal(scriptSaved.apiPool, undefined);
    assert.doesNotMatch(JSON.stringify(scriptSaved), /sk-live/);
    const cache = JSON.parse(store.getItem(api.API_CACHE_KEY));
    assert.equal(cache.apiPool[0].key, 'sk-live');
    assert.equal(cache.apiPool[0].url, 'https://gcli.example/v1');
    assert.equal(cache.apiPool[0].name, '哈基米');
  });
});

test('loadConfig 把脚本变量里的旧连接迁到浏览器缓存', () => {
  withPersistence(({ api, script, store }) => {
    script[SCRIPT_ID] = {
      schemeDefaultsVersion: 2,
      enabled: true,
      api: { source: 'custom', url: 'https://old.example/v1', key: 'sk-old', model: 'old' },
      apiPool: [{ id: 'api_primary', name: '旧', enabled: true, source: 'custom', url: 'https://old.example/v1', key: 'sk-old', model: 'old' }],
    };
    api.loadConfig();
    assert.equal(api.getTestConfig().apiPool[0].key, 'sk-old');
    const cache = JSON.parse(store.getItem(api.API_CACHE_KEY));
    assert.equal(cache.apiPool[0].key, 'sk-old');
    assert.equal(script[SCRIPT_ID].api, undefined);
    assert.equal(script[SCRIPT_ID].apiPool, undefined);
  });
});

test('loadConfig 优先使用浏览器缓存而不是脚本变量里的旧连接', () => {
  withPersistence(({ api, script, store }) => {
    store.setItem(api.API_CACHE_KEY, JSON.stringify({
      apiPool: [{ id: 'api_primary', name: '新', enabled: true, source: 'custom', url: 'https://new.example/v1', key: 'sk-new', model: 'new' }],
    }));
    script[SCRIPT_ID] = {
      schemeDefaultsVersion: 2,
      apiPool: [{ id: 'api_primary', name: '旧', enabled: true, source: 'custom', url: 'https://old.example/v1', key: 'sk-stale', model: 'old' }],
    };
    api.loadConfig();
    assert.equal(api.getTestConfig().apiPool[0].key, 'sk-new');
    assert.equal(api.getTestConfig().apiPool[0].url, 'https://new.example/v1');
  });
});

test('浏览器缓存不可用时连接仍回退写入脚本变量', () => {
  withPersistence(({ api, script }) => {
    delete globalThis.localStorage;
    api.setTestConfig({
      apiPool: [{ id: 'api_primary', name: '回退', enabled: true, source: 'custom', url: 'https://fallback.example/v1', key: 'sk-fallback', model: 'm' }],
    });
    api.saveConfig();
    const scriptSaved = script[SCRIPT_ID];
    assert.equal(scriptSaved.apiPool[0].key, 'sk-fallback');
    assert.equal(scriptSaved.api.url, 'https://fallback.example/v1');
  });
});
