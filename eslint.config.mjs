// ESLint 扁平配置：核心目的是 no-undef —— 在构建期抓出「漏接 import 的跨模块引用」。
// esbuild 打包时裸标识符会静默变成全局查找、不报错，只有运行时才崩；ESLint 在此把关。
import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        // 酒馆 iframe 注入的全局（运行时由宿主提供，非本项目定义）
        jQuery: 'readonly',
        eventOn: 'readonly',
        eventMakeLast: 'readonly',
        eventRemoveListener: 'readonly',
        eventEmit: 'readonly',
        tavern_events: 'readonly',
        iframe_events: 'readonly',
        generateRaw: 'readonly',
        getChatMessages: 'readonly',
        setChatMessages: 'readonly',
        getCurrentMessageId: 'readonly',
        getLorebooks: 'readonly',
        getCharLorebooks: 'readonly',
        getLorebookEntries: 'readonly',
        setLorebookEntries: 'readonly',
        getVariables: 'readonly',
        replaceVariables: 'readonly',
        insertOrAssignVariables: 'readonly',
        getTavernRegexes: 'readonly',
        updateTavernRegexesWith: 'readonly',
        injectPrompts: 'readonly',
        uninjectPrompts: 'readonly',
        TavernHelper: 'readonly',
        SillyTavern: 'readonly',
        getStContext: 'readonly',
        toastr: 'readonly',
        substitudeMacros: 'readonly',
        substituteParams: 'readonly',
        triggerSlash: 'readonly',
        getModelList: 'readonly',
        initializeGlobal: 'readonly',
        EjsTemplate: 'readonly',
        Mvu: 'readonly',
        _: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-empty': 'off',
      // 以下为原单文件遗留的风格问题，降级为告警，不阻断 verify（核心安全网是 no-undef）
      'no-useless-escape': 'warn',
      'no-useless-assignment': 'warn',
      'no-cond-assign': 'warn',
    },
  },
];
