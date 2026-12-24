import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'notebook-release-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function seedInstallers(withApk: boolean): { files: string; changelog: string; notes: string } {
  const files = join(dir, 'files');
  mkdirSync(files);
  writeFileSync(join(files, 'notebook-0.3.0-amd64.deb'), 'deb-bytes');
  writeFileSync(join(files, 'notebook-0.3.0-x86_64.AppImage'), 'appimage-bytes');
  writeFileSync(join(files, 'notebook-0.3.0-x64.exe'), 'exe-bytes');
  if (withApk) writeFileSync(join(files, 'notebook-0.3.0.apk'), 'apk-bytes');
  const changelog = join(dir, 'CHANGELOG.md');
  writeFileSync(changelog, '# Changelog\n\n## 0.3.0 — 2026-12-24\n\n- Invented change.\n');
  return { files, changelog, notes: join(dir, 'notes.md') };
}

test.skipIf(process.platform === 'win32')('release.sh notes names the APK and hashes it when present', () => {
  const { files, changelog, notes } = seedInstallers(true);
  execFileSync('bash', ['scripts/release.sh', 'notes', 'v0.3.0', files, notes, changelog]);
  const text = readFileSync(notes, 'utf8');
  expect(text).toContain('The computer installers are not signed yet.');
  expect(text).toContain('- **Android**: `notebook-0.3.0.apk`');
  expect(text).toMatch(/[0-9a-f]{64} {2}notebook-0\.3\.0\.apk/);
});

test.skipIf(process.platform === 'win32')('release.sh notes omits Android cleanly when no APK is present', () => {
  const { files, changelog, notes } = seedInstallers(false);
  execFileSync('bash', ['scripts/release.sh', 'notes', 'v0.3.0', files, notes, changelog]);
  const text = readFileSync(notes, 'utf8');
  expect(text).toContain('These installers are not signed yet.');
  expect(text).not.toContain('Android');
  expect(text).not.toContain('.apk');
  expect(text).not.toContain('arm64');
});

test.skipIf(process.platform === 'win32')('release.sh report includes the android job status and APK entry', () => {
  const { files } = seedInstallers(true);
  const reports = join(dir, 'reports');
  const out = join(dir, 'out');
  for (const [job, status] of [['check', 'success'], ['linux', 'success'], ['windows', 'success'],
    ['linux-arm64', 'success'], ['windows-arm64', 'failure'], ['mac', 'success'], ['android', 'skipped']] as const) {
    mkdirSync(join(reports, `report-${job}`), { recursive: true });
    writeFileSync(join(reports, `report-${job}`, 'status.txt'), `${status}\n`);
  }
  writeFileSync(join(files, 'notebook-0.3.0-arm64.deb'), 'arm');
  writeFileSync(join(reports, 'report-windows-arm64', 'run.log'), 'Installer failed');
  execFileSync('bash', ['scripts/release.sh', 'report', 'v0.3.0', reports, files, out, 'success']);
  const summary = readFileSync(join(out, 'summary.txt'), 'utf8');
  expect(summary).toContain('  linux-arm64: success');
  expect(summary).toContain('  windows-arm64: failure');
  expect(summary).toContain('  notebook-0.3.0-arm64.deb  3 bytes');
  expect(readFileSync(join(out, 'windows-arm64.log'), 'utf8')).toBe('Installer failed');
  expect(summary).toContain('  android: skipped');
  expect(summary).toContain('  notebook-0.3.0.apk  9 bytes');
});

test.skipIf(process.platform === 'win32').each([
  ['exe'], ['deb'], ['AppImage'], ['deb', 'AppImage', 'exe'],
])('release notes and upload with ARM files starting with %s', (...extensions) => {
  const { files, changelog, notes } = seedInstallers(false);
  const arm = extensions.map(ext => `notebook-0.3.0-arm64.${ext}`);
  for (const name of [...arm, 'notebook-0.3.0-arm64.dmg', 'notebook-0.3.0-x64.dmg']) {
    writeFileSync(join(files, name), name);
  }
  execFileSync('bash', ['scripts/release.sh', 'notes', 'v0.3.0', files, notes, changelog]);
  const text = readFileSync(notes, 'utf8');
  const [guide = '', hashes = ''] = text.split('### SHA-256');
  expect(guide).toMatch(/^### Which file.*\n\n- \*\*Windows\*\*.*Intel or AMD.*x64\.exe/);
  expect(guide).toMatch(/Linux.*amd64\.deb.*x86_64\.AppImage/);
  expect(guide).toMatch(/macOS.*arm64\.dmg.*x64\.dmg/);
  expect(guide.includes('Snapdragon')).toBe(extensions.includes('exe'));
  expect(guide.includes('Raspberry Pi')).toBe(extensions.some(ext => ext !== 'exe'));

  // Exercise publish without contacting GitHub.
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\nif [ "$2" = view ]; then exit 1; fi\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const upload = execFileSync('bash', ['scripts/release.sh', 'publish', 'v0.3.0', files, notes], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8',
  });
  for (const ext of ['exe', 'deb', 'AppImage']) {
    const name = `notebook-0.3.0-arm64.${ext}`;
    expect(guide.includes(name)).toBe(arm.includes(name));
    expect(upload.includes(name)).toBe(arm.includes(name));
    expect(hashes.includes(name)).toBe(arm.includes(name));
    if (arm.includes(name)) expect(hashes).toContain(`${createHash('sha256').update(name).digest('hex')}  ${name}`);
  }
});
