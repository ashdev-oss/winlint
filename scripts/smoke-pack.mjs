import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const npmCli = process.env.npm_execpath;
assert(npmCli, 'Run this smoke test through npm run smoke:pack.');
const npm = (args, cwd) => execFileSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8' });
const scratch = mkdtempSync(path.join(tmpdir(), 'winlint-packed-'));
try {
  const packed = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', scratch], root))[0];
  assert.equal(packed.version, manifest.version);
  for (const file of ['dist/cli.js', 'dist/index.js', 'dist/index.d.ts', 'README.md', 'LICENSE', 'SECURITY.md', 'docs/VALIDATION.md', 'package.json']) {
    assert(packed.files.some(item => item.path === file), 'Missing packed file: ' + file);
  }
  assert(!packed.files.some(item => /^(test|src|scripts)\//.test(item.path)), 'Development-only sources leaked into tarball');
  const install = path.join(scratch, 'install');
  mkdirSync(install);
  writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: 'winlint-smoke-fixture', version: '0.0.0', private: true, scripts: { smoke: 'winlint --version' } }));
  npm(['install', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', path.join(scratch, packed.filename)], install);
  assert.equal(npm(['run', '--silent', 'smoke'], install).trim(), manifest.version);
  const fixture = path.join(scratch, 'project');
  mkdirSync(fixture);
  const cli = path.join(install, 'node_modules', 'winlint', 'dist', 'cli.js');
  const run = (args) => spawnSync(process.execPath, [cli, ...args], { cwd: fixture, encoding: 'utf8' });
  assert.equal(run(['--version']).stdout.trim(), manifest.version);
  writeFileSync(path.join(fixture, 'package.json'), '{"scripts":{"clean":"rm -rf dist"}}');
  const bad = run(['--json', '--require-complete-scan', '.']);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).diagnostics[0].rule, 'posix-command');
  const baseline = run(['--create-baseline', '.']);
  assert.equal(baseline.status, 0);
  const file = path.join(fixture, 'baseline.json');
  writeFileSync(file, baseline.stdout);
  assert.equal(run(['--baseline', file, '--require-complete-scan', '.']).status, 0);
  writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ scripts: { clean: 'node --version' } }));
  // This is a static fixture: its script is never executed.
  assert.equal(run(['--json', '--require-complete-scan', '.']).status, 0);
  const importer = path.join(install, 'verify-import.mjs');
  writeFileSync(importer, "import { lint } from 'winlint'; if(typeof lint !== 'function') process.exitCode=1;");
  execFileSync(process.execPath, [importer], { cwd: install });
  console.log('Packed-install CLI and API smoke passed: ' + manifest.version);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
