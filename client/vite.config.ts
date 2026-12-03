
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Resolve y-monaco's deep Monaco import directly to the installed file.
const monacoEditorApi = fileURLToPath(
  new URL(
    './node_modules/monaco-editor/esm/vs/editor/editor.api.js',
    import.meta.url,
  ),
)

export default defineConfig({
  plugins: [react()],

  resolve: {
    alias: [
      {
        find: /^monaco-editor\/esm\/vs\/editor\/editor\.api\.js$/,
        replacement: monacoEditorApi,
      },
    ],
  },

  test: {
    environment: 'happy-dom',
    environmentOptions: {
      happyDOM: {
        url: 'http://localhost:3000',
      },
    },
    // Gives every Node version a working localStorage (see the file for why).
    setupFiles: ['./src/vitest.setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/vitest.setup.ts',
        'src/vite-env.d.ts',
      ],
    },
    server: {
      deps: {
        inline: ['y-monaco'],
      },
    },
  },

  server: { port: 3000, strictPort: true },
  preview: { port: 3000, strictPort: true },
})
