/**
 * Help docs startup validation (issue #250, plan items 41–42).
 *
 * index.js exports:
 * - validateHelpDocs(options?)
 */
import { expect } from 'chai';
import sinon from 'sinon';
import path from 'node:path';
import {
    HELP_FIXTURE_DIR,
    HELP_INVALID_FIXTURE_ROOT,
    restoreEnv,
    stubProcessExit
} from './help_helpers.js';

async function loadStartup() {
    const index = await import('../index.js');
    expect(index.validateHelpDocs, 'validateHelpDocs').to.be.a('function');
    return index;
}

describe('Help docs startup validation', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        sinon.restore();
        restoreEnv(originalEnv);
    });

    it('loads valid docs whether AI_HELP_ENABLED is on or off', async () => {
        const { validateHelpDocs } = await loadStartup();
        const exit = sinon.stub();
        for (const flag of ['true', 'false', undefined]) {
            if (flag === undefined) {
                delete process.env.AI_HELP_ENABLED;
            } else {
                process.env.AI_HELP_ENABLED = flag;
            }
            const result = await validateHelpDocs({
                docsDir: HELP_FIXTURE_DIR,
                exit,
                listen: sinon.stub()
            });
            expect(exit.called, String(flag)).to.equal(false);
            if (result?.topics) {
                expect(result.topics.length).to.be.greaterThan(0);
            }
        }
    });

    it('logs an error and requests exit before listening when docs are missing, invalid, or an image is missing', async () => {
        const { validateHelpDocs } = await loadStartup();
        const cases = [
            path.join(HELP_INVALID_FIXTURE_ROOT, 'does-not-exist'),
            path.join(HELP_INVALID_FIXTURE_ROOT, 'duplicate-slug'),
            path.join(HELP_INVALID_FIXTURE_ROOT, 'missing-image')
        ];

        for (const docsDir of cases) {
            const exit = sinon.stub();
            const listen = sinon.stub();
            const errorLog = sinon.stub(console, 'error');
            try {
                await validateHelpDocs({ docsDir, exit, listen });
            } catch (error) {
                if (error?.message?.startsWith('process.exit')) {
                    throw error;
                }
            }
            expect(errorLog.called, docsDir).to.equal(true);
            expect(exit.called, docsDir).to.equal(true);
            expect(exit.firstCall.args[0], docsDir).to.equal(1);
            expect(listen.called, docsDir).to.equal(false);
            errorLog.restore();
        }
    });

    it('does not exit the test runner when app is imported', async () => {
        const exit = stubProcessExit();
        const index = await import('../index.js');
        expect(index.app).to.be.a('function');
        expect(exit.called).to.equal(false);
    });
});
