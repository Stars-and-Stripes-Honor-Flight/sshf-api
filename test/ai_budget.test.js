/**
 * AI daily token and cost budget cap contract (issue #174).
 *
 * utils/ai_budget.js exports:
 * - readAiBudgetConfig(env?)
 * - estimateCostUsd(usage, pricing?)
 * - createAiBudget(options?)
 */
import { expect } from 'chai';
import sinon from 'sinon';

async function loadBudget() {
    let mod;
    try {
        mod = await import('../utils/ai_budget.js');
    } catch (error) {
        expect.fail(`utils/ai_budget.js is not implemented (${error.message})`);
    }
    expect(mod.readAiBudgetConfig, 'readAiBudgetConfig').to.be.a('function');
    expect(mod.estimateCostUsd, 'estimateCostUsd').to.be.a('function');
    expect(mod.createAiBudget, 'createAiBudget').to.be.a('function');
    return mod;
}

describe('AI daily budget cap utility', () => {
    afterEach(() => {
        sinon.restore();
    });

    it('reads defaults and valid env overrides, falling back with a warning on invalid values', async () => {
        const { readAiBudgetConfig } = await loadBudget();
        const warn = sinon.stub(console, 'warn');

        expect(readAiBudgetConfig({})).to.deep.equal({
            maxTokens: 20000000,
            maxCostUsd: 5
        });
        expect(warn.called).to.equal(false);

        expect(readAiBudgetConfig({
            AI_DAILY_MAX_TOKENS: ' 250000 ',
            AI_DAILY_MAX_COST_USD: ' 2.50 '
        })).to.deep.equal({
            maxTokens: 250000,
            maxCostUsd: 2.5
        });

        const fallback = readAiBudgetConfig({
            AI_DAILY_MAX_TOKENS: '0',
            AI_DAILY_MAX_COST_USD: '-1.5'
        });
        expect(fallback).to.deep.equal({
            maxTokens: 20000000,
            maxCostUsd: 5
        });
        expect(warn.callCount).to.equal(2);
    });

    it('estimates USD cost across prompt, output, and thoughts tokens', async () => {
        const { estimateCostUsd } = await loadBudget();
        const cost = estimateCostUsd({
            promptTokens: 2000,
            outputTokens: 300,
            thoughtsTokens: 100
        });
        expect(cost).to.be.a('number').and.to.be.greaterThan(0);
        expect(estimateCostUsd({ promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 })).to.equal(0);
    });

    it('fails closed when token or cost cap is reached and resets on UTC day rollover', async () => {
        const { createAiBudget } = await loadBudget();
        let currentNow = Date.UTC(2026, 11, 16, 23, 50, 0);
        const budget = createAiBudget({
            maxTokens: 1000,
            maxCostUsd: 1.0,
            now: () => currentNow
        });

        expect(budget.canSpend().allowed).to.equal(true);
        budget.record({ promptTokens: 600, outputTokens: 200, thoughtsTokens: 200 });

        const blocked = budget.canSpend();
        expect(blocked.allowed).to.equal(false);
        expect(blocked.reason).to.match(/token/i);
        expect(budget.snapshot().tokens).to.equal(1000);

        // Advance clock past midnight UTC.
        currentNow = Date.UTC(2026, 11, 17, 0, 1, 0);
        expect(budget.canSpend().allowed).to.equal(true);
        expect(budget.snapshot().tokens).to.equal(0);
        expect(budget.snapshot().day).to.equal('2026-12-17');
    });

    it('also blocks when daily USD cost cap is reached before the token cap', async () => {
        const { createAiBudget } = await loadBudget();
        const budget = createAiBudget({
            maxTokens: 1000000,
            maxCostUsd: 0.01,
            now: () => Date.UTC(2026, 11, 16, 12, 0, 0)
        });

        budget.record({ promptTokens: 100000, outputTokens: 10000, thoughtsTokens: 0 });
        const blocked = budget.canSpend();
        expect(blocked.allowed).to.equal(false);
        expect(blocked.reason).to.match(/cost/i);
    });
});
