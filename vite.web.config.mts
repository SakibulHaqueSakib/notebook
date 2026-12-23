/** The UI. Used on its own by `npm run dev:web`, and as the renderer by electron-vite. */
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** The dev server needs an inline script and a websocket. Builds keep the strict policy. */
const devPolicy: Plugin = {
  name: 'dev-csp',
  apply: 'serve',
  transformIndexHtml: (html) =>
    html
      .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
      .replace("connect-src 'none'", "connect-src 'self' ws:"),
};

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/ui'),
  base: './',
  plugins: [react(), devPolicy],
  server: { fs: { allow: [resolve(import.meta.dirname, 'src')] } },
});
