// electron-builder's afterPack: compile windows-cli.cs into the Windows app, with the C# compiler
// that is part of Windows. So the Windows installer is built on Windows.
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const names = require('./names.cjs');

exports.default = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'win32') return;
  if (process.platform !== 'win32') throw new Error('Build the Windows installer on Windows.');
  const bin = join(appOutDir, 'resources', 'bin');
  const temp = mkdtempSync(join(tmpdir(), 'windows-cli-'));
  try {
    mkdirSync(bin, { recursive: true });
    const source = join(temp, 'cli.cs');
    writeFileSync(source, readFileSync(join(__dirname, 'windows-cli.cs'), 'utf8').replace('@APP@', packager.appInfo.productFilename));
    execFileSync(join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      ['/nologo', '/optimize', '/target:exe', `/out:${join(bin, names.linux.executableName + '.exe')}`, source], { stdio: 'inherit' });
  } finally { rmSync(temp, { recursive: true, force: true }); }
};
