import base from "@mediahub/config/eslint/base.mjs";

export default [
  ...base,
  {
    ignores: [".next/**"],
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
  },
];
