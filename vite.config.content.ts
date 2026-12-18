import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: resolve(__dirname, 'src/content/moexInject.ts'),
      name: 'MoexExamBankInject',
      formats: ['iife'],
      fileName: () => 'moex-inject.js',
    },
    rollupOptions: {
      output: {
        extend: true,
      },
    },
  },
});
