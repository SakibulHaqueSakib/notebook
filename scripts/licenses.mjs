// Writes THIRD-PARTY-LICENSES.txt for what the installers ship: the production packages
// (electron-builder packs exactly those), the two build tools and the PDF viewer that leave
// code in the screens, and Electron with its Chromium, Node and ffmpeg. `npm run dist` runs this.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replace(/\r\n?/g, '\n').trim();
const lock = JSON.parse(read('package-lock.json')).packages;

const paths = Object.keys(lock).filter(path => path.startsWith('node_modules/') && !lock[path].dev);
paths.push('node_modules/vite', 'node_modules/rolldown', 'node_modules/pdfjs-dist');

const sections = new Map();
for (const path of paths) {
  if (!existsSync(new URL(path, root))) {
    if (lock[path].optional) continue;
    throw new Error(`${path} is not installed. Run npm ci.`);
  }
  const { version, license } = JSON.parse(read(`${path}/package.json`));
  const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const files = readdirSync(new URL(path, root)).filter(file => /^(licen[cs]e|copying|notice)/i.test(file)).sort();
  if (!files.length) throw new Error(`${name} has no licence file: add its text by hand in scripts/licenses.mjs.`);
  // Vite's file also lists what its own tools bundle; only Vite's licence applies to the code it leaves.
  const text = files.map(file => read(`${path}/${file}`).split('\n# Licenses of bundled dependencies')[0].trim()).join('\n\n');
  sections.set(`${name} ${version}`, `${name} ${version} (${license})\n\n${text}`);
}

const electron = createRequire(import.meta.url)('electron');
const chrome = spawnSync(electron, ['-p', 'process.versions.chrome + " " + process.versions.node'],
  { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' });
if (chrome.status !== 0) throw new Error('Cannot ask Electron for its versions.');
const [chromium, node] = chrome.stdout.trim().split(' ');
const version = JSON.parse(read('node_modules/electron/package.json')).version;

const rule = '\n\n' + '-'.repeat(78) + '\n\n';
writeFileSync(new URL('THIRD-PARTY-LICENSES.txt', root), [
  'THIRD-PARTY LICENCES\n\nThis app includes the software below. Each part keeps its own licence.',
  `Electron ${version}, with Chromium ${chromium} and Node.js ${node}\n\n` +
    'The licences of Chromium, Node.js and everything inside them are in the file\n' +
    'LICENSES.chromium.html, installed with the app.\n\n' +
    'ffmpeg: the app includes the ffmpeg library that comes with Electron (libffmpeg.so,\n' +
    'ffmpeg.dll or libffmpeg.dylib). It is licensed under the GNU LGPL version 2.1 or later,\n' +
    'is loaded as a separate library that you may replace, and is not changed by us.\n' +
    'Its notice and licence text are in LICENSES.chromium.html. Its source is the ffmpeg\n' +
    `that Chromium ${chromium} uses: https://chromium.googlesource.com/chromium/third_party/ffmpeg\n\n` +
    read('node_modules/electron/LICENSE'),
  ...[...sections.keys()].sort().map(key => sections.get(key)),
].join(rule) + '\n');
console.log(`THIRD-PARTY-LICENSES.txt: ${sections.size} packages and Electron ${version}.`);
