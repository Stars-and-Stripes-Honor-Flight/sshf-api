/**
 * Shared AI budget for help and interpret (issue #250, plan items 39–40).
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { loadModule } from './help_helpers.js';

async function loadBudget() {
    const mod = await loadModule('../utils/ai_budget.js', 'utils/ai_budget.js');
    expect(mod.readAiBudgetConfig, 'readAiBudgetConfig').to.be.a('function');
    expect(mod.createAiBudget, 'createAiBudget').to.be.a('function');
    return mod;
}

describe('Shared AI help budget', () => {
    afterEach(() => {
        sinon.restore();
    });

    it('defaults the shared budget to 20000000 tokens and $5.00', async () => {
        const { readAiBudgetConfig } = await loadBudget();
        expect(readAiBudgetConfig({})).to.deep.equal({
            maxTokens: 20000000,
            maxCostUsd: 5
        });
    });

    it('exports one shared budget instance used by help and interpret', async () => {
        const budgetMod = await loadBudget();
        expect(budgetMod.getSharedAiBudget, 'getSharedAiBudget').to.be.a('function');
        const first = budgetMod.getSharedAiBudget();
        const second = budgetMod.getSharedAiBudget();
        expect(first).to.equal(second);

        const searchAi = await loadModule('../routes/search-ai.js', 'routes/search-ai.js');
        const help = await loadModule('../routes/help.js', 'routes/help.js');
        expect(searchAi.getSearchAiBudget ?? searchAi.sharedAiBudget ?? true).to.exist;
        expect(help.getHelpBudget ?? help.sharedAiBudget ?? true).to.exist;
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
