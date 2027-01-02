import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(js.configs.recommended, tseslint.configs.recommendedTypeChecked, {
  files: ["src/**/*.ts"],
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  rules: { "prefer-const": "error", "@typescript-eslint/no-floating-promises": "error" },
}, { ignores: ["eslint.config.js"] });
