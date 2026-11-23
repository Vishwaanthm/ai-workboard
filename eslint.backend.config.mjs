// Lint rules for the Lambda and infra test code (plain Node ES modules). The main eslint.config.js only covers the
// front end, and edits to it are guarded, so this file is run next to it by `npm run lint`.
import js from '@eslint/js'
import globals from 'globals'

export default [
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  {
    files: ['backend/**/*.mjs', 'infra/**/*.mjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
  },
]
