import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import ui from './vite.web.config.mts';

export default defineConfig({
  main: {
    envPrefix: ['MAIN_VITE_', 'VITE_'],
    build: { rollupOptions: { input: {
      index: resolve(import.meta.dirname, 'src/main/index.ts'),
      // Run beside the app to read a calendar file (src/node/calendarLink.ts).
      icsWorker: resolve(import.meta.dirname, 'src/node/icsWorker.ts'),
    } } },
  },
  preload: {
    build: {
      // A sandboxed preload can only require `electron`, so everything else is bundled.
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.ts') },
        external: ['electron'],
      },
    },
  },
  renderer: {
    ...ui,
    build: {
      outDir: resolve(import.meta.dirname, 'out/renderer'),
      // A small file made into a `data:` address would be refused: the page takes fonts from itself only.
      assetsInlineLimit: 0,
      rollupOptions: { input: resolve(import.meta.dirname, 'src/ui/index.html') },
    },
  },
});
