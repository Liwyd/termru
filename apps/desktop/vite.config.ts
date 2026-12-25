import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { myketPersianPlugin } from './myket-persian.ts';

// Tauri expects a fixed dev port and no auto-clearing of the terminal
// (the Rust watcher prints next to it).
export default defineConfig({
  plugins: [myketPersianPlugin(process.env.VITE_TERMRU_DISTRIBUTION === 'myket'), svelte()],
  define: {
    'import.meta.env.VITE_TERMRU_DISTRIBUTION': JSON.stringify(
      process.env.VITE_TERMRU_DISTRIBUTION ?? 'github',
    ),
  },
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_PLATFORM'],
  server: {
    port: 1420,
    strictPort: true,
    host: process.env.TAURI_DEV_HOST || '127.0.0.1',
  },
  build: {
    target: 'esnext',
    minify: 'oxc',
    sourcemap: true,
  },
});
