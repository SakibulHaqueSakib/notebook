/** The screens and the desk service for the phone, in out/android/web. Used by `npm run android:build`. */
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import ui from './vite.web.config.mts';

const here = (path: string) => resolve(import.meta.dirname, path);
/**
 * What stands in for each Node module. One that is not here stops the build: add what the phone needs of
 * it, or, if only a computer can do that, the file that asks for it to `computerOnly`.
 */
export const phoneModules: Record<string, string> = {
  'node:fs': here('src/android/fs.ts'),
  'node:fs/promises': here('src/android/fs.ts'),
  'node:path': here('src/android/path.ts'),
  ...Object.fromEntries(
    ['crypto', 'os', 'util', 'timers/promises', 'child_process', 'zlib', 'net'].map((name) => [`node:${name}`, here('src/android/node.ts')]),
  ),
};
/** Parts of the desk service that are not in the app: Zotero, docling, LaTeX, the vault import, calendar links, the setup text for agents. */
const computerOnly = /^(\.\/(zotero|fulltext|latex|extras|vaultImport|place|calendarLink)|\.\.\/agent\/setup)$/;

const phone: Plugin = {
  name: 'phone',
  enforce: 'pre',
  resolveId(id, importer) {
    if (computerOnly.test(id) && /\/src\/node\/[^/]+$/.test(importer ?? '')) return here('src/android/computerOnly.ts');
    if (!id.startsWith('node:')) return;
    if (!phoneModules[id]) this.error(`${importer} needs ${id}, which src/android does not have yet.`);
    return phoneModules[id];
  },
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html
      // What Net.java got for `phoneFetch` comes from the app's own address.
      .replace("connect-src 'none'", "connect-src 'self'")
      .replace('<script type="module"', '<script type="module" src="../android/main.ts"></script>\n    $&'),
  },
};

export default defineConfig({
  ...ui,
  plugins: [phone, ...ui.plugins!],
  base: '/',
  define: { 'process.env.NOTEBOOK_STATE': '"/state"' },
  build: {
    outDir: here('out/android/web'),
    emptyOutDir: true,
    // As on the computer: a small file made into a `data:` address would be refused.
    assetsInlineLimit: 0,
  },
});
