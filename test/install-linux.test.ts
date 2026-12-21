// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER = join(ROOT, 'scripts', 'install-linux.sh');

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

test('install-linux.sh passes bash syntax check and dry-run matrix', () => {
  execFileSync('bash', ['-n', INSTALLER]);

  for (const arch of ['x64', 'arm64']) {
    for (const method of ['appimage', 'deb']) {
      const out = execFileSync(
        'bash',
        [INSTALLER, '--version', 'v1.1.0', '--arch', arch, '--method', method, '--dry-run'],
        { encoding: 'utf8' },
      );
      assert.ok(out.includes('Version:   v1.1.0'));
      assert.ok(out.includes(`Arch:      ${arch}`));
      assert.ok(out.includes(`Method:    ${method}`));
      assert.ok(out.includes(`SHA256SUMS-${arch}.txt`));
    }
  }
});

test('install-linux.sh rejects malformed version tags and unsupported flags', () => {
  for (const badVersion of ['../bad', 'v1;rm', 'main', '1.1.0']) {
    const res = spawnSync('bash', [INSTALLER, '--version', badVersion, '--dry-run'], {
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0, `expected failure for version ${badVersion}`);
  }
  const badArch = spawnSync('bash', [INSTALLER, '--arch', 'mips', '--dry-run'], { encoding: 'utf8' });
  assert.notEqual(badArch.status, 0);
  const badMethod = spawnSync('bash', [INSTALLER, '--method', 'rpm', '--dry-run'], { encoding: 'utf8' });
  assert.notEqual(badMethod.status, 0);
  const emptyInstallDir = spawnSync('bash', [INSTALLER, '--install-dir', '', '--dry-run'], { encoding: 'utf8' });
  assert.notEqual(emptyInstallDir.status, 0);
  const emptySourceDir = spawnSync('bash', [INSTALLER, '--source-dir', '', '--dry-run'], { encoding: 'utf8' });
  assert.notEqual(emptySourceDir.status, 0);
});

test('install-linux.sh performs offline SHA-256 verified AppImage install and clean uninstall', () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'colympus-install-ok-'));
  const fakeHome = join(tmp, 'home');
  const srcDir = join(tmp, 'release');
  try {
    execFileSync('mkdir', ['-p', fakeHome, srcDir]);
    const payload = '#!/bin/sh\necho colympus-test\n';
    const assetName = 'Colympus_1.1.0_amd64.AppImage';
    const assetPath = join(srcDir, assetName);
    writeFileSync(assetPath, payload, 'utf8');
    chmodSync(assetPath, 0o755);
    writeFileSync(join(srcDir, 'SHA256SUMS-x64.txt'), `${sha256(payload)}  ${assetName}\n`, 'utf8');

    const env = { ...process.env, HOME: fakeHome, XDG_DATA_HOME: join(fakeHome, '.local', 'share') };
    const installOut = execFileSync(
      'bash',
      [INSTALLER, '--version', 'v1.1.0', '--arch', 'x64', '--method', 'appimage', '--source-dir', srcDir],
      { encoding: 'utf8', env },
    );
    assert.ok(installOut.includes(`Verified SHA-256 for ${assetName}`));

    const binPath = join(fakeHome, '.local', 'bin', 'colympus');
    const desktopPath = join(fakeHome, '.local', 'share', 'applications', 'colympus.desktop');
    assert.equal(existsSync(binPath), true);
    assert.equal(existsSync(desktopPath), true);
    assert.equal(readFileSync(binPath, 'utf8'), payload);
    const desktop = readFileSync(desktopPath, 'utf8');
    assert.ok(desktop.includes('Name=Colympus'));
    assert.ok(desktop.includes(`Exec="${binPath}"`));

    execFileSync('bash', [INSTALLER, '--uninstall'], { encoding: 'utf8', env });
    assert.equal(existsSync(binPath), false);
    assert.equal(existsSync(desktopPath), false);

    // Relative --install-dir with spaces resolves to an absolute quoted Exec= path.
    const realHome = realpathSync(fakeHome);
    const relOut = execFileSync(
      'bash',
      [INSTALLER, '--version', 'v1.1.0', '--arch', 'x64', '--method', 'appimage', '--source-dir', srcDir, '--install-dir', 'my apps'],
      { encoding: 'utf8', env, cwd: fakeHome },
    );
    assert.ok(relOut.includes(join(realHome, 'my apps', 'colympus')));
    const relDesktop = readFileSync(desktopPath, 'utf8');
    assert.ok(relDesktop.includes(`Exec="${join(realHome, 'my apps', 'colympus')}"`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('install-linux.sh fails closed on SHA-256 mismatch and unsafe filenames', () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'colympus-install-fail-'));
  const fakeHome = join(tmp, 'home');
  const srcDir = join(tmp, 'release');
  try {
    execFileSync('mkdir', ['-p', fakeHome, srcDir]);
    const env = { ...process.env, HOME: fakeHome, XDG_DATA_HOME: join(fakeHome, '.local', 'share') };
    const assetName = 'Colympus_1.1.0_amd64.AppImage';
    writeFileSync(join(srcDir, assetName), 'tampered-bytes', 'utf8');
    writeFileSync(
      join(srcDir, 'SHA256SUMS-x64.txt'),
      `${sha256('expected-bytes')}  ${assetName}\n`,
      'utf8',
    );

    const mismatch = spawnSync(
      'bash',
      [INSTALLER, '--version', 'v1.1.0', '--arch', 'x64', '--source-dir', srcDir],
      { encoding: 'utf8', env },
    );
    assert.notEqual(mismatch.status, 0);
    assert.ok(mismatch.stderr.includes('SHA-256 mismatch'));
    assert.equal(existsSync(join(fakeHome, '.local', 'bin', 'colympus')), false);

    writeFileSync(
      join(srcDir, 'SHA256SUMS-x64.txt'),
      `${sha256('tampered-bytes')}  ../evil.AppImage\n`,
      'utf8',
    );
    const traversal = spawnSync(
      'bash',
      [INSTALLER, '--version', 'v1.1.0', '--arch', 'x64', '--source-dir', srcDir],
      { encoding: 'utf8', env },
    );
    assert.notEqual(traversal.status, 0);
    assert.ok(traversal.stderr.includes('unsafe asset filename'));

    writeFileSync(
      join(srcDir, 'SHA256SUMS-x64.txt'),
      `${sha256('tampered-bytes')}  -evil.AppImage\n`,
      'utf8',
    );
    const leadingDash = spawnSync(
      'bash',
      [INSTALLER, '--version', 'v1.1.0', '--arch', 'x64', '--source-dir', srcDir],
      { encoding: 'utf8', env },
    );
    assert.notEqual(leadingDash.status, 0);
    assert.ok(leadingDash.stderr.includes('unsafe asset filename'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
