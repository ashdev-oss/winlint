import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeScript } from '../src/shell.js';
import { lintSource } from '../src/rules/source.js';

/** These commands are our own controlled harmless fixtures, never target source. */
const shell = (command: string) => spawnSync(command, { shell: true, encoding: 'utf8', timeout: 5000, windowsHide: true });
describe('controlled platform behavior corroborates representative diagnostics', () => {
  it('observes default-shell inline assignment divergence and a portable Node alternative', () => {
    const incompatible = 'WINLINT_FIXTURE_VALUE=ok node -e "process.stdout.write(process.env.WINLINT_FIXTURE_VALUE)"';
    const portable = 'node -e "process.stdout.write(\'ok\')"';
    expect(analyzeScript(incompatible, { where: 'fixture' }).map(d => d.rule)).toContain('inline-env');
    expect(analyzeScript(portable, { where: 'fixture' }).map(d => d.rule)).not.toContain('inline-env');
    const actual = shell(incompatible);
    if (process.platform === 'win32') expect(actual.status).not.toBe(0);
    else { expect(actual.status).toBe(0); expect(actual.stdout).toBe('ok'); }
    const good = shell(portable);
    expect(good.status).toBe(0);
    expect(good.stdout).toBe('ok');
  });

  it('corroborates the PATH delimiter and portable alternative', () => {
    const values = process.platform === 'win32' ? ['C:\\programs', 'D:\\tools'] : ['/programs', '/tools'];
    const joined = values.join(path.delimiter);
    expect(joined.split(path.delimiter)).toEqual(values);
    if (process.platform === 'win32') expect(joined.split(':')).not.toEqual(values);
    else expect(joined.split(':')).toEqual(values);
    expect(lintSource('src/app.js', "process.env.PATH.split(':')").map(d => d.rule)).toContain('path-delimiter');
    expect(lintSource('src/app.js', 'process.env.PATH.split(path.delimiter)').map(d => d.rule)).not.toContain('path-delimiter');
  });

  it('corroborates the direct CMD shim issue on Windows using only our benign fixture', async () => {
    const bad = lintSource('src/app.js', "import { spawn } from 'node:child_process'; spawn('npm', ['--version']);");
    expect(bad.map(d => d.rule)).toContain('spawn-cmd');
    const good = lintSource('src/app.js', "import { spawn } from 'node:child_process'; spawn(process.execPath, ['--version']);");
    expect(good.map(d => d.rule)).not.toContain('spawn-cmd');
    if (process.platform === 'win32') {
      const folder = await mkdtemp(path.join(tmpdir(), 'winlint-shim-truth-'));
      try {
        const shim = path.join(folder, 'fixture.cmd');
        await writeFile(shim, '@echo ok\r\n');
        const direct = spawnSync(shim, [], { encoding: 'utf8', timeout: 5000, windowsHide: true });
        expect(direct.status).not.toBe(0);
      } finally { await rm(folder, { recursive: true, force: true }); }
    }
    expect(spawnSync(process.execPath, ['--version'], { encoding: 'utf8', timeout: 5000 }).status).toBe(0);
  });
});
