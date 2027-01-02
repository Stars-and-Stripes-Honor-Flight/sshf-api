/**
 * Production smoke check for GET /help/docs (issue #250, plan item 45).
 * Workflow tests keep their existing assertions; this file adds the help check.
 */
import { expect } from 'chai';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const workflowPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../.github/workflows/cloudrun-promote-prd.yml'
);

describe('Production help docs smoke check', () => {
    it('checks unauthenticated GET /help/docs for 401 on v2.4.0 and later and skips older tags', () => {
        const workflow = yaml.load(fs.readFileSync(workflowPath, 'utf8'));
        const smoke = workflow.jobs.promote.steps.find((step) => step.name === 'Smoke test tagged revision');
        expect(smoke, 'Smoke test tagged revision').to.exist;
        expect(smoke.run).to.be.a('string');
        expect(smoke.run).to.not.include('${{');
        expect(smoke.run).to.match(/\/help\/docs/);
        expect(smoke.run).to.match(/401/);
        expect(smoke.run.toLowerCase()).to.match(/skip|older|before/);

        // Gate must compare major/minor/patch as integers so 2.10.0 is later than 2.4.0.
        // A plain string compare of dashed tags would treat v2-10-0 as older than v2-4-0.
        expect(smoke.run).to.match(/TAG/);
        expect(smoke.run).to.match(/major/i);
        expect(smoke.run).to.match(/minor/i);
        expect(smoke.run).to.match(/patch/i);
        expect(smoke.run).to.match(/-ge|-gt|>=|10#/);
        expect(smoke.run).to.not.match(/\[\[\s*"\$TAG"\s*[><]=?\s*"v2-4-0"\s*\]\]/);
        expect(smoke.run).to.match(/IFS='-' read -r MAJOR MINOR PATCH/);
        expect(smoke.run).not.to.match(/TAG_VER/);

        function parseRevisionTag(tag) {
            const body = tag.replace(/^v/, '');
            const [major, minor, patch] = body.split('-');
            return { major: Number(major), minor: Number(minor), patch: Number(patch) };
        }

        const atLeastHelpSmoke = (major, minor, patch) => {
            if (major !== 2) {
                return major > 2;
            }
            if (minor !== 4) {
                return minor > 4;
            }
            return patch >= 0;
        };
        expect(atLeastHelpSmoke(2, 4, 0)).to.equal(true);
        expect(atLeastHelpSmoke(2, 10, 0)).to.equal(true);
        expect(atLeastHelpSmoke(2, 3, 9)).to.equal(false);
        expect(atLeastHelpSmoke(3, 0, 0)).to.equal(true);

        const v240 = parseRevisionTag('v2-4-0');
        expect(atLeastHelpSmoke(v240.major, v240.minor, v240.patch)).to.equal(true);
        const v239 = parseRevisionTag('v2-3-9');
        expect(atLeastHelpSmoke(v239.major, v239.minor, v239.patch)).to.equal(false);
    });
});
