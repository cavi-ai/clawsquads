import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["dist/**"] },
  {
    files: ["**/*.ts", "src/control-ui/*/*-app/**/*.js"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.control-ui.json", "./tsconfig.tab.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "no-empty": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "ConditionalExpression[test.type='BinaryExpression'][test.operator='instanceof'][test.right.name='Error']",
          message: "Format a caught error with formatErrorMessage, or errorText in the browser bundle.",
        },
      ],
    },
  },
);
