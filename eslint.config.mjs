// @ts-check

import { defineConfig, globalIgnores } from "eslint/config";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";
import unicorn from "eslint-plugin-unicorn";
import importPlugin from "eslint-plugin-import-x";
import stylistic from "@stylistic/eslint-plugin";
import jsdoc from "eslint-plugin-jsdoc";

export default defineConfig([
  globalIgnores(["node_modules", "dist"]),

  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    name: "Plygins",
    plugins: {
      unicorn,
      "import-x": importPlugin,
      "@stylistic": stylistic,
    },
  },
  {
    name: "Stylic",
    rules: {
      "@stylistic/spaced-comment": ["error", "always", { markers: ["/"] }],
      "@typescript-eslint/array-type": ["error", { default: "array-simple" }],
      "@typescript-eslint/consistent-type-definitions": "error",
      "unicorn/catch-error-name": "error",
      "import-x/order": ["error"],
    },
  },
  {
    name: "jsdoc",
    plugins: {
      jsdoc,
    },
    rules: {
      "jsdoc/no-bad-blocks": "error",
      "jsdoc/no-multi-asterisks": ["error", { allowWhitespace: true }],
      "jsdoc/require-asterisk-prefix": "error",
      "jsdoc/valid-types": "error",
    },
  },
  {
    // Relax strict rules
    rules: {
      "@typescript-eslint/no-explicit-any": ["off"],
    },
  },
  {
    rules: {
      // Strict rules
      eqeqeq: ["error", "smart"],
      "no-duplicate-imports": "error",
      // Ref: https://github.com/typescript-eslint/typescript-eslint/issues/3797
      "valid-typeof": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_.+", ignoreRestSiblings: true },
      ],
      "@typescript-eslint/explicit-member-accessibility": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-import-type-side-effects": "error",
      "unicorn/no-useless-spread": "error",
      "unicorn/no-array-reduce": "error",
      "unicorn/no-for-each": "error",
    },
  },
  {
    files: [`**/*.${tseslint.extensions.js.join(",")}`],
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-check": false,
          "ts-expect-error": true,
          "ts-ignore": true,
          "ts-nocheck": true,
        },
      ],
    },
  },
  {
    files: [`**/*.${tseslint.extensions.ts.join(",")}`],
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-check": true,
          "ts-expect-error": "allow-with-description",
          "ts-ignore": true,
          "ts-nocheck": true,
        },
      ],
    },
  },
  prettier,

  {
    // See https://github.com/prettier/eslint-config-prettier#special-rules
    name: "Post prettier",
    rules: {
      curly: "error",
    },
  },
]);
