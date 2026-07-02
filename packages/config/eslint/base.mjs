// @mediahub/config 共享 eslint flat config 基座。
// 各 app/package 在自己的 eslint.config.mjs 中 import 并展开本数组，
// 再追加各自的 languageOptions.parserOptions.project 与 ignores。
import tseslint from "typescript-eslint";

/** @type {import('eslint').Linter.Config[]} */
const base = [
  {
    ignores: [
      "**/dist/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/node_modules/**",
      "**/coverage/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": "error",
    },
  },
];

export default base;
