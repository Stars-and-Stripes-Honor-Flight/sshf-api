import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const workflowPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../.github/workflows/cloudrun-promote-prd.yml',
);
const sourceWorkflowPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../.github/workflows/cloudrun-source.yml',
);
const workflow = yaml.load(fs.readFileSync(workflowPath, 'utf8'));
const sourceWorkflow = yaml.load(fs.readFileSync(sourceWorkflowPath, 'utf8'));
const promoteSteps = workflow.jobs.promote.steps;

// A release tag git accepts. Inserted by the runner into the run script, it
// closes the double quote, runs touch, and comments out the rest of the line
// so the semver test sees VERSION=v1.2.3.
const QUOTE_BREAKOUT = 'v1.2.3";touch${IFS}sentinel;#';
const EARLY_BREAKOUT = '";touch${IFS}sentinel;"';
const NEWLINE_BREAKOUT = 'v1.2.3"\ntouch${IFS}sentinel\n#';
const SHA256 = `sha256:${'ab'.repeat(32)}`;
const SAFE_URL = 'https://example.invalid/rev';

const SECRET_PLACEHOLDERS = {
    PROJECT_ID: 'project-placeholder',
    SERVICE_NAME: 'service-placeholder',
    REGION: 'region-placeholder',
    WORKLOAD_IDENTITY_PROVIDER: 'wip-placeholder',
    SERVICE_ACCOUNT: 'sa-placeholder',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.invalid/token',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'placeholder-not-a-secret',
};

function stepNamed(name) {
    const step = promoteSteps.find((candidate) => candidate.name === name);
    expect(step, name).to.not.equal(undefined);
    expect(step.run, name).to.be.a('string');
    return step;
}

function literalWorkflowEnv() {
    const env = {};
    for (const [key, value] of Object.entries(workflow.env || {})) {
        if (typeof value === 'string' && !value.includes('${{')) {
            env[key] = value;
        }
    }
    return env;
}

// actions/runner v2.338.2 TemplateReader.ParseScalar splits ${{ }} out of a
// string and evaluates format(), whose argument is ConvertToString(). That
// returns the raw string with no shell escaping.
function expandExpressions(text, ctx) {
    const values = {
        'github.event_name': ctx.eventName ?? '',
        'github.event.release.tag_name': ctx.releaseTag ?? '',
        'github.sha': ctx.sha ?? '',
        'inputs.version': ctx.inputVersion ?? '',
        'steps.version.outputs.commit': ctx.commit ?? '',
        'steps.version.outputs.version': ctx.version ?? '',
        'steps.version.outputs.revision_tag': ctx.revisionTag ?? '',
        'steps.digest.outputs.digest': ctx.digest ?? '',
        'steps.deploy.outputs.url': ctx.url ?? '',
    };
    return text.replace(/\$\{\{\s*([^{}]+?)\s*\}\}/g, (match, raw) => {
        const key = raw.trim();
        if (!Object.prototype.hasOwnProperty.call(values, key)) {
            throw new Error(`No context value for ${key}`);
        }
        return values[key];
    });
}

function writeExecutable(file, body) {
    fs.writeFileSync(file, body, { mode: 0o755 });
}

function readLog(file) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function resolveRealGit() {
    const found = spawnSync('which', ['git'], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) {
        return found.stdout.trim().split('\n')[0];
    }
    return '/usr/bin/git';
}

function prepareWorkspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-prd-'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const realGit = resolveRealGit();
    const logs = {
        git: path.join(root, 'git.log'),
        gcloud: path.join(root, 'gcloud.log'),
        crane: path.join(root, 'crane.log'),
        curl: path.join(root, 'curl.log'),
    };
    writeExecutable(path.join(bin, 'git'), `#!/bin/bash
printf '%s\\n' "$*" >> "${logs.git}"
exec "${realGit}" "$@"
`);
    writeExecutable(path.join(bin, 'gcloud'), `#!/bin/bash
printf '%s\\n' "$*" >> "${logs.gcloud}"
if [[ "$1 $2 $3" == "artifacts docker images" ]]; then
  printf '%s\\n' "${SHA256}"
fi
if [[ "$1 $2 $3" == "run services describe" ]]; then
  printf '%s\\n' '{"status":{"traffic":[{"tag":"v1-2-3","url":"https://example.invalid"}]}}'
fi
exit 0
`);
    writeExecutable(path.join(bin, 'crane'), `#!/bin/bash
printf '%s\\n' "$*" >> "${logs.crane}"
exit 0
`);
    writeExecutable(path.join(bin, 'curl'), `#!/bin/bash
printf '%s\\n' "$*" >> "${logs.curl}"
exit 0
`);

    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    const git = (args) => {
        const result = spawnSync('git', args, {
            cwd: repo,
            encoding: 'utf8',
            env: {
                ...process.env,
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_TERMINAL_PROMPT: '0',
                GIT_CONFIG_COUNT: '1',
                GIT_CONFIG_KEY_0: 'commit.gpgsign',
                GIT_CONFIG_VALUE_0: 'false',
            },
        });
        if (result.status !== 0) {
            throw new Error(result.stderr || result.stdout);
        }
        return result.stdout.trim();
    };
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'README'), 'seed\n');
    git(['add', 'README']);
    git(['commit', '-q', '-m', 'seed']);
    const sha = git(['rev-parse', 'HEAD']);
    git(['tag', 'v1.2.3']);

    return { root, repo, bin, logs, sha };
}

function runStep(step, ctx, workspace) {
    const script = expandExpressions(step.run, ctx);
    const stepEnv = {};
    for (const [key, value] of Object.entries(step.env || {})) {
        stepEnv[key] = expandExpressions(String(value), ctx);
    }
    const outputFile = path.join(workspace.root, 'github-output.txt');
    const scriptFile = path.join(workspace.root, 'step.sh');
    fs.writeFileSync(scriptFile, script);
    const result = spawnSync('bash', ['-e', scriptFile], {
        cwd: workspace.repo,
        encoding: 'utf8',
        env: {
            PATH: `${workspace.bin}${path.delimiter}${process.env.PATH}`,
            HOME: process.env.HOME || workspace.root,
            TMPDIR: os.tmpdir(),
            LANG: 'C',
            GITHUB_OUTPUT: outputFile,
            ...literalWorkflowEnv(),
            ...SECRET_PLACEHOLDERS,
            ...stepEnv,
        },
    });
    return {
        status: result.status,
        stdout: result.stdout || '',
        stderr: result.stderr || '',
        sentinel: path.join(workspace.repo, 'sentinel'),
        output: readLog(outputFile),
        gitLog: readLog(workspace.logs.git),
        gcloudLog: readLog(workspace.logs.gcloud),
        craneLog: readLog(workspace.logs.crane),
        curlLog: readLog(workspace.logs.curl),
    };
}

function assertNoCommand(result) {
    expect(fs.existsSync(result.sentinel), `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).to.equal(false);
}

function refAccepted(name) {
    const result = spawnSync('git', ['check-ref-format', '--allow-onelevel', `refs/tags/${name}`]);
    return result.status === 0;
}

describe('Cloud Run workflow static shell-injection checks', () => {
    it('does not interpolate GitHub Actions expressions in any run script', () => {
        for (const [label, doc] of [
            ['cloudrun-promote-prd.yml', workflow],
            ['cloudrun-source.yml', sourceWorkflow],
        ]) {
            for (const [jobName, job] of Object.entries(doc.jobs || {})) {
                for (const step of job.steps || []) {
                    if (typeof step.run === 'string') {
                        expect(
                            step.run,
                            `${label} job ${jobName} step "${step.name}" interpolates \${{ }} directly in run:`,
                        ).to.not.include('${{');
                    }
                }
            }
        }
    });
});

describe('production promotion workflow shell inputs', function () {
    this.timeout(20000);
    let space;

    before(function () {
        if (process.platform === 'win32') {
            this.skip();
        }
        space = prepareWorkspace();
    });

    after(() => {
        if (space) {
            fs.rmSync(space.root, { recursive: true, force: true });
        }
    });

    beforeEach(() => {
        for (const file of Object.values(space.logs)) {
            fs.rmSync(file, { force: true });
        }
        fs.rmSync(path.join(space.repo, 'sentinel'), { force: true });
        fs.rmSync(path.join(space.root, 'github-output.txt'), { force: true });
    });

    it('rejects a legal release tag that closes the double quote and still looks like v1.2.3', () => {
        expect(refAccepted(QUOTE_BREAKOUT)).to.equal(true);
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'release',
            releaseTag: QUOTE_BREAKOUT,
            sha: space.sha,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.output).to.not.match(/^version=/m);
    });

    it('creates no file when a legal release tag breaks the script before the semver check', () => {
        expect(refAccepted(EARLY_BREAKOUT)).to.equal(true);
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'release',
            releaseTag: EARLY_BREAKOUT,
            sha: 'a'.repeat(40),
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
    });

    it('rejects a workflow_dispatch version that closes the double quote before git runs', () => {
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'workflow_dispatch',
            inputVersion: QUOTE_BREAKOUT,
            sha: 'a'.repeat(40),
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.gitLog).to.equal('');
        expect(result.output).to.not.match(/^version=/m);
    });

    it('rejects a workflow_dispatch version that inserts a newline and a command', () => {
        expect(refAccepted(NEWLINE_BREAKOUT)).to.equal(false);
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'workflow_dispatch',
            inputVersion: NEWLINE_BREAKOUT,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.gitLog).to.equal('');
    });

    it('rejects a non-semver workflow_dispatch version before git rev-list', () => {
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'workflow_dispatch',
            inputVersion: 'v1.2.3-rc.1',
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.gitLog).to.equal('');
    });

    it('records version outputs for a semver release tag', () => {
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'release',
            releaseTag: 'v1.2.3',
            sha: space.sha,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.equal(0);
        expect(result.output).to.include(`version=v1.2.3\n`);
        expect(result.output).to.include(`commit=${space.sha}\n`);
        expect(result.output).to.include('revision_tag=v1-2-3\n');
    });

    it('resolves a semver workflow_dispatch tag with git rev-list', () => {
        const result = runStep(stepNamed('Resolve version and commit'), {
            eventName: 'workflow_dispatch',
            inputVersion: 'v1.2.3',
        }, space);
        assertNoCommand(result);
        expect(result.status).to.equal(0);
        expect(result.gitLog).to.match(/rev-list/);
        expect(result.output).to.include(`version=v1.2.3\n`);
        expect(result.output).to.include(`commit=${space.sha}\n`);
        expect(result.output).to.include('revision_tag=v1-2-3\n');
    });

    it('does not run shell from the commit output before gcloud', () => {
        const result = runStep(stepNamed('Resolve dev image digest for released commit'), {
            commit: `${'a'.repeat(40)}";touch\${IFS}sentinel;#`,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.gcloudLog).to.equal('');
    });

    it('describes the dev image for a 40-hex commit', () => {
        const result = runStep(stepNamed('Resolve dev image digest for released commit'), {
            commit: space.sha,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.equal(0);
        expect(result.gcloudLog).to.include(`sha-${space.sha}`);
        expect(result.output).to.include(`digest=${SHA256}\n`);
    });

    it('does not run shell from the version output before crane or gcloud', () => {
        const result = runStep(stepNamed('Copy image digest to production registry'), {
            version: QUOTE_BREAKOUT,
            digest: SHA256,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.craneLog).to.equal('');
        expect(result.gcloudLog).to.equal('');
    });

    it('does not run shell from the digest output before crane', () => {
        const result = runStep(stepNamed('Copy image digest to production registry'), {
            version: 'v1.2.3',
            digest: `${SHA256}";touch\${IFS}sentinel;#`,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.craneLog).to.equal('');
    });

    it('copies a semver image tag with crane', () => {
        const result = runStep(stepNamed('Copy image digest to production registry'), {
            version: 'v1.2.3',
            digest: SHA256,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.equal(0);
        expect(result.craneLog).to.include('cp');
        expect(result.craneLog).to.include('v1.2.3');
        expect(result.craneLog).to.include(SHA256);
    });

    it('does not run shell from the revision tag before the smoke test', () => {
        const result = runStep(stepNamed('Smoke test tagged revision'), {
            revisionTag: 'v1-2-3";touch${IFS}sentinel;#',
        }, space);
        assertNoCommand(result);
        expect(result.status).to.not.equal(0);
        expect(result.gcloudLog).to.equal('');
        expect(result.curlLog).to.equal('');
    });

    it('smoke-tests a dashed semver revision tag', () => {
        const result = runStep(stepNamed('Smoke test tagged revision'), {
            revisionTag: 'v1-2-3',
        }, space);
        assertNoCommand(result);
        expect(result.status).to.equal(0);
        expect(result.gcloudLog).to.match(/services describe/);
        expect(result.curlLog).to.not.equal('');
    });

    it('does not run shell from the version output in the summary', () => {
        const result = runStep(stepNamed('Show output'), {
            version: QUOTE_BREAKOUT,
            digest: SHA256,
            url: SAFE_URL,
        }, space);
        assertNoCommand(result);
    });

    it('does not run shell from the unquoted deploy url in the summary', () => {
        const result = runStep(stepNamed('Show output'), {
            version: 'v1.2.3',
            digest: SHA256,
            url: ';touch${IFS}sentinel;#',
        }, space);
        assertNoCommand(result);
    });

    it('prints a semver promotion summary', () => {
        const result = runStep(stepNamed('Show output'), {
            version: 'v1.2.3',
            digest: SHA256,
            url: SAFE_URL,
        }, space);
        assertNoCommand(result);
        expect(result.status).to.equal(0);
        expect(result.stdout).to.include('Promoted v1.2.3');
        expect(result.stdout).to.include(SHA256);
        expect(result.stdout).to.include(SAFE_URL);
    });
});
