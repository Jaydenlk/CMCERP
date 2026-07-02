import base from "@mediahub/config/eslint/base.mjs";

export default [
  ...base,
  {
    // src/generated/** 为 scripts/generate-types.mjs 的生成产物，非手写代码，不纳入 lint 范围。
    ignores: ["src/generated/**"],
  },
];
