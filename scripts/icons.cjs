// Draws build/icon.svg at every size. Run after changing the SVG: npm run icons
const { app, BrowserWindow } = require('electron');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const out = join(__dirname, '../build');
const svg = 'data:image/svg+xml;base64,' + readFileSync(join(out, 'icon.svg')).toString('base64');
const u32 = (...values) => Buffer.from(values.flatMap(v => [v >>> 24, v >>> 16 & 255, v >>> 8 & 255, v & 255]));

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false });
  await window.loadURL('about:blank');
  // margin: macOS icons leave a clear edge (824 of 1024), the others fill the square.
  const draw = async (size, margin = 0) => Buffer.from((await window.webContents.executeJavaScript(`new Promise((done, fail) => {
    const image = new Image();
    image.onload = () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
      canvas.getContext('2d').drawImage(image, ${size * margin}, ${size * margin}, ${size * (1 - 2 * margin)}, ${size * (1 - 2 * margin)});
      done(canvas.toDataURL('image/png'));
    };
    image.onerror = () => fail(new Error('Cannot draw icon.svg'));
    image.src = '${svg}';
  })`)).split(',')[1], 'base64');

  mkdirSync(join(out, 'icons'), { recursive: true });
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) writeFileSync(join(out, `icons/${size}x${size}.png`), await draw(size));

  // Windows .ico: a directory of PNGs.
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map(size => draw(size)));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(images[i].length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += images[i].length;
  });
  writeFileSync(join(out, 'icon.ico'), Buffer.concat([head, ...images]));

  // macOS .icns: typed PNG blocks.
  const blocks = [];
  for (const [type, size] of Object.entries({ icp4: 16, icp5: 32, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 })) {
    const png = await draw(size, 100 / 1024);
    blocks.push(Buffer.from(type), u32(png.length + 8), png);
  }
  const body = Buffer.concat(blocks);
  writeFileSync(join(out, 'icon.icns'), Buffer.concat([Buffer.from('icns'), u32(body.length + 8), body]));
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
