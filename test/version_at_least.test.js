/**
 * Cloud Run revision-tag version gate used by the production promote smoke step.
 * Tests spawn the real script with process.execPath so they run on Windows and Linux.
 */
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(repoRoot, 'scripts', 'ci', 'version-at-least.mjs');

function runVersionAtLeast(tag, minimum = '2.4.0') {
    return spawnSync(process.execPath, [scriptPath, tag, minimum], {
        encoding: 'utf8',
        cwd: repoRoot
    });
}

function combinedOutput(result) {
    return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

describe('scripts/ci/version-at-least.mjs', () => {
    before(() => {
        expect(fs.existsSync(scriptPath), `${scriptPath} is not implemented`).to.equal(true);
    });

    it('exists so the promote workflow can call it', () => {
        expect(fs.existsSync(scriptPath), scriptPath).to.equal(true);
    });

    it('exits 0 for v2-4-0, v2-10-0, and v3-0-0 against 2.4.0', () => {
        for (const tag of ['v2-4-0', 'v2-10-0', 'v3-0-0']) {
            const result = runVersionAtLeast(tag);
            expect(result.error, tag).to.equal(undefined);
            expect(result.status, `${tag} stdout=${result.stdout} stderr=${result.stderr}`).to.equal(0);
        }
    });

    it('exits non-zero for v2-3-9, v2-3-1, and v1-99-99 against 2.4.0', () => {
        for (const tag of ['v2-3-9', 'v2-3-1', 'v1-99-99']) {
            const result = runVersionAtLeast(tag);
            expect(result.error, tag).to.equal(undefined);
            expect(result.status, tag).to.not.equal(0);
            expect(result.status, tag).to.not.equal(null);
        }
    });

    it('fails malformed or empty tags with a clear message', () => {
        for (const tag of ['', '   ', 'v2.4.0', '2-4-0', 'v2-4', 'not-a-tag', 'v2-4-0-extra']) {
            const result = runVersionAtLeast(tag);
            expect(result.error, JSON.stringify(tag)).to.equal(undefined);
            expect(result.status, JSON.stringify(tag)).to.not.equal(0);
            expect(result.status, JSON.stringify(tag)).to.not.equal(null);
            const output = combinedOutput(result);
            expect(output, JSON.stringify(tag)).to.match(/invalid|malformed|tag|version/i);
            expect(output.trim().length, JSON.stringify(tag)).to.be.greaterThan(0);
        }
    });

    it('fails when the tag or minimum version argument is missing', () => {
        const missingBoth = spawnSync(process.execPath, [scriptPath], {
            encoding: 'utf8',
            cwd: repoRoot
        });
        expect(missingBoth.status).to.not.equal(0);
        expect(combinedOutput(missingBoth)).to.match(/invalid|malformed|tag|version|usage|argument/i);

        const missingMinimum = spawnSync(process.execPath, [scriptPath, 'v2-4-0'], {
            encoding: 'utf8',
            cwd: repoRoot
        });
        expect(missingMinimum.status).to.not.equal(0);
        expect(combinedOutput(missingMinimum)).to.match(/invalid|malformed|tag|version|usage|argument/i);
    });
});
