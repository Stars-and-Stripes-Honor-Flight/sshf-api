/**
 * Production smoke check for GET /help/docs (issue #250, plan item 45).
 * The version gate lives in scripts/ci/version-at-least.mjs; this file
 * asserts the promote workflow calls that script instead of parsing the tag in bash.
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

        expect(smoke.run).to.match(/node\s+scripts\/ci\/version-at-least\.mjs/);
        expect(smoke.run).to.match(/["']?\$TAG["']?/);
        expect(smoke.run).to.match(/2\.4\.0/);
        expect(smoke.run).to.not.match(/\bMAJOR\b/);
        expect(smoke.run).to.not.match(/\bMINOR\b/);
        expect(smoke.run).to.not.match(/\bPATCH\b/);
        expect(smoke.run).to.not.match(/IFS=['"]-['"]\s+read/);
        expect(smoke.run).to.not.match(/at_least_help_smoke/);
        expect(smoke.run).to.not.match(/\[\[\s*"\$TAG"\s*[><]=?\s*"v2-4-0"\s*\]\]/);
    });
});
