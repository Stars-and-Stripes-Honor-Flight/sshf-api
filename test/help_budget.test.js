/**
 * Shared AI budget for help and interpret (issue #250, plan items 39–40).
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { loadModule, restoreEnv } from './help_helpers.js';

async function loadBudget() {
    const mod = await loadModule('../utils/ai_budget.js', 'utils/ai_budget.js');
    expect(mod.readAiBudgetConfig, 'readAiBudgetConfig').to.be.a('function');
    expect(mod.createAiBudget, 'createAiBudget').to.be.a('function');
    return mod;
}

async function resetSharedBudgetIfPresent() {
    try {
        const mod = await import('../utils/ai_budget.js');
        if (typeof mod.resetSharedAiBudget === 'function') {
            mod.resetSharedAiBudget();
        }
    } catch {
        // Module or reset helper is not implemented yet.
    }
}

describe('Shared AI help budget', () => {
    const originalEnv = { ...process.env };

    afterEach(async () => {
        sinon.restore();
        restoreEnv(originalEnv);
        await resetSharedBudgetIfPresent();
    });

    it('defaults the shared budget to 20000000 tokens and $5.00', async () => {
        const { readAiBudgetConfig } = await loadBudget();
        expect(readAiBudgetConfig({})).to.deep.equal({
            maxTokens: 20000000,
            maxCostUsd: 5
        });
    });

    it('shares one budget so exhausting help spend also blocks interpret with 429', async () => {
        const budgetMod = await loadBudget();
        expect(budgetMod.getSharedAiBudget, 'getSharedAiBudget').to.be.a('function');
        expect(budgetMod.resetSharedAiBudget, 'resetSharedAiBudget').to.be.a('function');
        budgetMod.resetSharedAiBudget();

        const shared = budgetMod.getSharedAiBudget();
        expect(budgetMod.getSharedAiBudget()).to.equal(shared);

        // $5.00 cost cap: 2,000,000 output tokens * $2.50 / 1M = $5.00.
        shared.record({ promptTokens: 0, outputTokens: 2000000, thoughtsTokens: 0 });
        expect(shared.canSpend().allowed).to.equal(false);
        expect(shared.canSpend().reason).to.match(/cost/i);

        process.env.AI_HELP_ENABLED = 'true';
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';

        const { createPostSearchInterpret } = await loadModule('../routes/search-ai.js', 'routes/search-ai.js');
        const interpretQuestion = sinon.stub();
        const interpret = createPostSearchInterpret({
            interpretQuestion,
            auditLog: sinon.stub()
        });
        const interpretRes = {
            statusCode: null,
            body: null,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                this.body = payload;
                return this;
            }
        };
        await interpret({
            body: { question: 'veterans from Racine' },
            user: { email: 'volunteer@example.org' }
        }, interpretRes);
        expect(interpretRes.statusCode).to.equal(429);
        expect(interpretQuestion.called).to.equal(false);

        const { createPostHelpAsk } = await loadModule('../routes/help.js', 'routes/help.js');
        const { loadHelpDocs } = await loadModule('../models/help_docs.js', 'models/help_docs.js');
        const { HELP_FIXTURE_DIR, createReq, createRes, userFor } = await import('./help_helpers.js');
        const generateJson = sinon.stub();
        const help = createPostHelpAsk({
            generateJson,
            docs: loadHelpDocs({ docsDir: HELP_FIXTURE_DIR }),
            auditLog: sinon.stub()
        });
        const helpRes = createRes();
        await help(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), helpRes);
        expect(helpRes.statusCode).to.equal(429);
        expect(generateJson.called).to.equal(false);

        budgetMod.resetSharedAiBudget();
        expect(budgetMod.getSharedAiBudget().canSpend().allowed).to.equal(true);
    });

    it('does not double-count cachedTokens when recording usage', async () => {
        const { createAiBudget } = await loadBudget();
        const budget = createAiBudget({
            maxTokens: 100000,
            maxCostUsd: 5,
            now: () => Date.UTC(2026, 11, 16, 12, 0, 0)
        });
        budget.record({
            promptTokens: 1000,
            outputTokens: 50,
            thoughtsTokens: 0,
            cachedTokens: 800
        });
        expect(budget.snapshot().tokens).to.equal(1050);
    });

    it('blocks help with 429 when the cost cap is reached even if the token cap is not', async () => {
        const { createAiBudget } = await loadBudget();
        const { createPostHelpAsk } = await loadModule('../routes/help.js', 'routes/help.js');
        const { loadHelpDocs } = await loadModule('../models/help_docs.js', 'models/help_docs.js');
        const { HELP_FIXTURE_DIR, createReq, createRes, userFor } = await import('./help_helpers.js');

        process.env.AI_HELP_ENABLED = 'true';
        const budget = createAiBudget({
            maxTokens: 20000000,
            maxCostUsd: 0.01,
            now: () => Date.UTC(2026, 11, 16, 12, 0, 0)
        });
        budget.record({ promptTokens: 100000, outputTokens: 10000, thoughtsTokens: 0 });
        expect(budget.canSpend().allowed).to.equal(false);
        expect(budget.canSpend().reason).to.match(/cost/i);

        const generateJson = sinon.stub();
        const handler = createPostHelpAsk({
            generateJson,
            docs: loadHelpDocs({ docsDir: HELP_FIXTURE_DIR }),
            budget,
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res);
        expect(res.statusCode).to.equal(429);
        expect(generateJson.called).to.equal(false);
    });

    it('still honors an explicit lower token cap', async () => {
        const { readAiBudgetConfig, createAiBudget } = await loadBudget();
        expect(readAiBudgetConfig({ AI_DAILY_MAX_TOKENS: '1000' }).maxTokens).to.equal(1000);
        const budget = createAiBudget({
            env: { AI_DAILY_MAX_TOKENS: '1000', AI_DAILY_MAX_COST_USD: '5' },
            now: () => Date.UTC(2026, 11, 16, 12, 0, 0)
        });
        budget.record({ promptTokens: 900, outputTokens: 100, thoughtsTokens: 0 });
        expect(budget.canSpend().allowed).to.equal(false);
        expect(budget.canSpend().reason).to.match(/token/i);
    });
});
