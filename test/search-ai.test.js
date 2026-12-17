/**
 * POST /search/interpret and GET /search/catalog feature discovery tests (issue #174).
 *
 * routes/search-ai.js exports:
 * - createPostSearchInterpret(deps?)
 * - postSearchInterpret
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { buildSearchCatalog } from '../models/search_catalog.js';
import { getSearchCatalog } from '../routes/search-structured.js';
import { dbSession } from '../utils/db.js';

async function loadSearchAi() {
    let mod;
    try {
        mod = await import('../routes/search-ai.js');
    } catch (error) {
        expect.fail(`routes/search-ai.js is not implemented (${error.message})`);
    }
    expect(mod.createPostSearchInterpret, 'createPostSearchInterpret').to.be.a('function');
    expect(mod.postSearchInterpret, 'postSearchInterpret').to.be.a('function');
    return mod;
}

function createRes() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

function createReq(body, email = 'volunteer@example.org') {
    return {
        body,
        user: { email }
    };
}

describe('AI search routes and feature discovery', () => {
    const originalInterpretFlag = process.env.AI_SEARCH_INTERPRET_ENABLED;

    afterEach(() => {
        sinon.restore();
        if (originalInterpretFlag === undefined) {
            delete process.env.AI_SEARCH_INTERPRET_ENABLED;
        } else {
            process.env.AI_SEARCH_INTERPRET_ENABLED = originalInterpretFlag;
        }
    });

    it('returns 404 when AI_SEARCH_INTERPRET_ENABLED is off without calling Vertex or budget', async () => {
        const { createPostSearchInterpret } = await loadSearchAi();
        delete process.env.AI_SEARCH_INTERPRET_ENABLED;
        const interpretQuestion = sinon.stub();
        const budget = { canSpend: sinon.stub(), record: sinon.stub() };
        global.fetch = sinon.stub();

        const handler = createPostSearchInterpret({ interpretQuestion, budget });
        const res = createRes();
        await handler(createReq({ question: 'veterans from Racine' }), res);

        expect(res.status.calledWith(404)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({
            error: 'AI search interpretation is not enabled'
        });
        expect(interpretQuestion.called).to.equal(false);
        expect(budget.canSpend.called).to.equal(false);
        expect(global.fetch.called).to.equal(false);
    });

    it('returns 400 for invalid requests or SSNs before touching Vertex or logging raw SSNs', async () => {
        const { createPostSearchInterpret } = await loadSearchAi();
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';
        const interpretQuestion = sinon.stub();
        const auditLog = sinon.stub();

        const handler = createPostSearchInterpret({ interpretQuestion, auditLog });
        const res = createRes();
        await handler(createReq({ question: 'find veteran 123-45-6789' }), res);

        expect(res.status.calledWith(400)).to.equal(true);
        const body = res.json.firstCall.args[0];
        expect(body.error).to.match(/^Validation failed:/);
        expect(body.error).to.not.include('123-45-6789');
        expect(interpretQuestion.called).to.equal(false);
        expect(auditLog.called).to.equal(false);
    });

    it('returns 429 when daily AI budget is exhausted and emits a budget_exceeded audit event', async () => {
        const { createPostSearchInterpret } = await loadSearchAi();
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';
        const interpretQuestion = sinon.stub();
        const budget = {
            canSpend: sinon.stub().returns({ allowed: false, reason: 'Daily AI cost cap reached' }),
            record: sinon.stub()
        };
        const auditLog = sinon.stub();

        const handler = createPostSearchInterpret({ interpretQuestion, budget, auditLog });
        const res = createRes();
        await handler(createReq({ question: 'veterans from Racine' }), res);

        expect(res.status.calledWith(429)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.match(/cap|budget/i);
        expect(interpretQuestion.called).to.equal(false);
        expect(auditLog.calledOnce).to.equal(true);
        expect(auditLog.firstCall.args[0].outcome).to.equal('budget_exceeded');
    });

    it('interprets a plain-language question, records usage, audits, and never queries CouchDB', async () => {
        const { createPostSearchInterpret } = await loadSearchAi();
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';
        global.fetch = sinon.stub();

        const interpretQuestion = sinon.stub().resolves({
            parsed: {
                types: ['Veteran'],
                text: '',
                conditions: [
                    { field: 'address.city', op: 'equals', stringValue: 'Racine' },
                    { field: 'apparel.jacket_size', op: 'is_empty' }
                ],
                explanation: 'Veterans from Racine needing a jacket.',
                unsupported: []
            },
            usage: { promptTokens: 1500, outputTokens: 110, thoughtsTokens: 0, totalTokens: 1610 },
            model: 'gemini-2.5-flash',
            location: 'us-central1'
        });
        const budget = {
            canSpend: sinon.stub().returns({ allowed: true }),
            record: sinon.stub()
        };
        const auditLog = sinon.stub();

        const handler = createPostSearchInterpret({ interpretQuestion, budget, auditLog });
        const res = createRes();
        await handler(createReq({ question: 'veterans from Racine who need a jacket' }), res);

        expect(global.fetch.called).to.equal(false);
        if (res.status.called) {
            expect(res.status.firstCall.args[0]).to.equal(200);
        }
        const body = res.json.firstCall.args[0];
        expect(body.structured.types).to.deep.equal(['Veteran']);
        expect(body.structured.conditions).to.deep.equal([
            { field: 'address.city', op: 'equals', value: 'Racine' },
            { field: 'apparel.jacket_size', op: 'is_empty' }
        ]);
        expect(body.dropped).to.deep.equal([]);
        expect(body.catalogVersion).to.equal(buildSearchCatalog().version);
        expect(budget.record.calledOnce).to.equal(true);
        expect(auditLog.calledOnce).to.equal(true);
        expect(auditLog.firstCall.args[0].outcome).to.equal('success');
    });

    it('maps empty interpretation to 422, invalid Vertex output to 502, and unavailability/timeout to 503', async () => {
        const { createPostSearchInterpret } = await loadSearchAi();
        const { VertexAiError } = await import('../utils/vertex_ai.js');
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';

        const budget = {
            canSpend: sinon.stub().returns({ allowed: true }),
            record: sinon.stub()
        };
        const auditLog = sinon.stub();

        // 422 when nothing executable survives
        const emptyHandler = createPostSearchInterpret({
            interpretQuestion: sinon.stub().resolves({
                parsed: {
                    types: ['Veteran'],
                    text: '',
                    conditions: [{ field: 'nonexistent.field', op: 'equals', stringValue: 'x' }],
                    explanation: 'Nothing mapped.',
                    unsupported: []
                },
                usage: { promptTokens: 1000, outputTokens: 50, thoughtsTokens: 0, totalTokens: 1050 },
                model: 'gemini-2.5-flash'
            }),
            budget,
            auditLog
        });
        const res422 = createRes();
        await emptyHandler(createReq({ question: 'something unsearchable' }), res422);
        expect(res422.status.calledWith(422)).to.equal(true);
        expect(res422.json.firstCall.args[0].dropped).to.be.an('array').that.is.not.empty;

        // 502 on INVALID_RESPONSE
        const badJsonHandler = createPostSearchInterpret({
            interpretQuestion: sinon.stub().rejects(new VertexAiError('Bad JSON', 'INVALID_RESPONSE')),
            budget,
            auditLog
        });
        const res502 = createRes();
        await badJsonHandler(createReq({ question: 'veterans' }), res502);
        expect(res502.status.calledWith(502)).to.equal(true);

        // 503 on UNAVAILABLE / TIMEOUT / CONFIG_ERROR
        for (const code of ['UNAVAILABLE', 'TIMEOUT', 'CONFIG_ERROR']) {
            const unavailHandler = createPostSearchInterpret({
                interpretQuestion: sinon.stub().rejects(new VertexAiError('Down', code)),
                budget,
                auditLog
            });
            const res503 = createRes();
            await unavailHandler(createReq({ question: 'veterans' }), res503);
            expect(res503.status.calledWith(503), code).to.equal(true);
        }
    });

    it('exposes features.interpret on GET /search/catalog without mutating buildSearchCatalog().version', async () => {
        const baselineVersion = buildSearchCatalog().version;

        delete process.env.AI_SEARCH_INTERPRET_ENABLED;
        const offRes = createRes();
        await getSearchCatalog(createReq({}), offRes);
        const offBody = offRes.json.firstCall.args[0];
        expect(offBody.features).to.deep.equal({ interpret: false });
        expect(offBody.version).to.equal(baselineVersion);

        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';
        const onRes = createRes();
        await getSearchCatalog(createReq({}), onRes);
        const onBody = onRes.json.firstCall.args[0];
        expect(onBody.features).to.deep.equal({ interpret: true });
        expect(onBody.version).to.equal(baselineVersion);
        expect(buildSearchCatalog()).to.not.have.property('features');
    });

    it('mounts POST /search/interpret in Express after express.json() and without dbSession', async () => {
        await loadSearchAi();
        const stack = app._router.stack;
        const jsonIndex = stack.findIndex((layer) => !layer.route && layer.handle?.name === 'jsonParser');
        const routeIndex = stack.findIndex((layer) => (
            layer.route && layer.route.path === '/search/interpret' && layer.route.methods.post
        ));
        expect(jsonIndex, 'express.json() middleware').to.be.at.least(0);
        expect(routeIndex, 'POST /search/interpret route').to.be.greaterThan(jsonIndex);

        const routeLayer = stack[routeIndex];
        expect(routeLayer.route.stack.some((layer) => layer.handle === dbSession)).to.equal(false);
    });
});
