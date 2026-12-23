// The app's name and ids live in src/shared/app.ts. Packaging reads them from there
// (electron-builder.yml extends this file).
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const source = readFileSync(join(__dirname, '../src/shared/app.ts'), 'utf8');
function read(key) {
  const found = source.match(new RegExp(`${key} = '([^'\\n]+)'`));
  if (!found) throw new Error(`${key} is missing in src/shared/app.ts`);
  return found[1];
}
const name = read('APP_NAME');
const cli = read('CLI_NAME');

module.exports = {
  appId: read('APP_ID'),
  productName: name,
  artifactName: `${cli}-\${version}-\${arch}.\${ext}`,
  // Written into the packaged package.json, which Electron takes the app's name from.
  extraMetadata: { productName: name, desktopName: `${cli}.desktop` },
  // The address is a placeholder, as is `homepage` in package.json: set the publisher's before release.
  linux: { executableName: cli, maintainer: `${name} <noreply@example.invalid>` },
  deb: { packageName: cli },
};
