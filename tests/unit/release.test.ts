import { execFileSync } from 'node:child_process';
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
});

test.skipIf(process.platform === 'win32')('release.sh report includes the android job status and APK entry', () => {
  const { files } = seedInstallers(true);
  const reports = join(dir, 'reports');
  const out = join(dir, 'out');
  for (const [job, status] of [['check', 'success'], ['linux', 'success'], ['windows', 'success'], ['mac', 'success'], ['android', 'skipped']] as const) {
    mkdirSync(join(reports, `report-${job}`), { recursive: true });
    writeFileSync(join(reports, `report-${job}`, 'status.txt'), `${status}\n`);
  }
  execFileSync('bash', ['scripts/release.sh', 'report', 'v0.3.0', reports, files, out, 'success']);
  const summary = readFileSync(join(out, 'summary.txt'), 'utf8');
  expect(summary).toContain('  android: skipped');
  expect(summary).toContain('  notebook-0.3.0.apk  9 bytes');
});
