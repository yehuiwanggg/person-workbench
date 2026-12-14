import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

// 第一版以“能拦住真实错误”为目标：推荐规则里噪声大的先降为 warn，
// 但语法错误、未定义变量、hooks 调用顺序仍然是 error。
export default tseslint.config(
  {
    ignores: [
      'out/**',
      'dist/**',
      'node_modules/**',
      '.shots/**',
      'native/screenshot-capture/bin/**',
      // 只在本地比对用的参考代码（.gitignore 里同样排除），不参与 lint。
      '.tmp-dsh-src/**',
      'test/dsh-web-ui-ref/**',
      '*.tgz',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
      '@typescript-eslint/no-unused-expressions': 'warn',
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  {
    // design/ 下的原型脚本是直接给浏览器打开的静态页，不是 Node 模块。
    // 原型里常见 `cond && render()` 这类表达式语句，不是真实逻辑错误。
    files: ['design/**/*.js'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    rules: {
      'no-unused-expressions': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
    },
  },
  {
    files: ['plugins/**/*.js', 'scripts/**/*.mjs', '**/*.mjs', 'test/**/*.{ts,mjs}'],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-empty': 'warn',
      'no-useless-escape': 'warn',
      // 插件里的 ANSI/控制字符正则是有意匹配，不是误用。
      'no-control-regex': 'off',
    },
  },
  {
    files: ['plugins/dsh-dev-workbench/lib/client.js'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    // 这些正则就是在匹配控制字符（ANSI、文件名里的非法字符），不是误用。
    files: [
      'src/main/files/file-path.ts',
      'src/main/hot-reload/hot-reload.ts',
      'src/main/ssh/ssh.ts',
      'src/shared/design.ts',
      'src/shared/dsh-url.ts',
    ],
    rules: { 'no-control-regex': 'off' },
  },
)
