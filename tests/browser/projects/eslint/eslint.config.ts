import parser from "@typescript-eslint/parser";

export default [{ files: ["**/*.ts"], languageOptions: { parser }, rules: { "no-debugger": "error" } }];
