/**
 * POST /help/ask endpoint contract (issue #250, plan items 11–25, 33–34, 36, 38, 42).
 *
 * routes/help.js exports:
 * - createPostHelpAsk(deps?)
 * - postHelpAsk
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { dbSession } from '../utils/db.js';
import {
    HELP_FIXTURE_DIR,
    createReq,
    createRes,
    defaultHelpAnswer,
    loadModule,
    restoreEnv,
    userFor,
    vertexHelpResult
} from './help_helpers.js';

async function loadHelpRoutes() {
    const mod = await loadModule('../routes/help.js', 'routes/help.js');
    expect(mod.createPostHelpAsk, 'createPostHelpAsk').to.be.a('function');
    expect(mod.postHelpAsk, 'postHelpAsk').to.be.a('function');
    return mod;
}

async function loadFixtureDocs() {
    const { loadHelpDocs } = await loadModule('../models/help_docs.js', 'models/help_docs.js');
    return loadHelpDocs({ docsDir: HELP_FIXTURE_DIR });
}

function allowedBudget() {
    return {
        canSpend: sinon.stub().returns({ allowed: true }),
        record: sinon.stub().returns({ estimatedCostUsd: 0.001 })
    };
}

describe('POST /help/ask', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        sinon.restore();
        restoreEnv(originalEnv);
    });

    it('returns 404 when AI_HELP_ENABLED is unset or not true and does not call Vertex', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub();
        global.fetch = sinon.stub();

        for (const flag of [undefined, 'false', 'TRUE', '1']) {
            if (flag === undefined) {
                delete process.env.AI_HELP_ENABLED;
            } else {
                process.env.AI_HELP_ENABLED = flag;
            }
            const handler = createPostHelpAsk({ generateJson, docs, budget: allowedBudget() });
            const res = createRes();
            await handler(createReq({
                body: { question: 'How do I check in guardians for training?' },
                user: userFor(['READ'])
            }), res);
            expect(res.statusCode, String(flag)).to.equal(404);
            expect(res.body, String(flag)).to.deep.equal({ error: 'AI help is not enabled' });
        }
        expect(generateJson.called).to.equal(false);
        expect(global.fetch.called).to.equal(false);
    });

    it('returns 401 without a token', async () => {
        await loadHelpRoutes();
        const route = app._router.stack.find((layer) => (
            layer.route && layer.route.path === '/help/ask' && layer.route.methods.post
        ));
        expect(route, 'POST /help/ask is mounted').to.exist;
        const res = createRes();
        let nextCalled = false;
        await route.route.stack[0].handle({ headers: {} }, res, () => {
            nextCalled = true;
        });
        expect(nextCalled).to.equal(false);
        expect(res.statusCode).to.equal(401);
        expect(res.body.message).to.match(/^Unauthorized:/);
        expect(route.route.stack[0].handle.name).to.equal('authenticate');
    });

    it('lets REVIEW-only and MEDICAL-only users receive 200', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));

        for (const role of ['REVIEW', 'MEDICAL']) {
            const handler = createPostHelpAsk({
                generateJson,
                docs,
                budget: allowedBudget(),
                auditLog: sinon.stub()
            });
            const res = createRes();
            await handler(createReq({
                body: { question: 'How do I check in guardians for training?' },
                user: userFor([role])
            }), res);
            expect(res.statusCode, role).to.equal(200);
            expect(res.body.answer, role).to.be.a('string').and.not.empty;
        }
    });

    it('returns the 200 answer shape with expanded sources and labeled links', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body).to.include.keys('answer', 'answered', 'sources', 'links');
        expect(res.body.answer).to.be.a('string');
        expect(res.body.answered).to.equal(true);
        expect(res.body.sources).to.be.an('array').that.is.not.empty;
        expect(res.body.sources[0]).to.include.keys('slug', 'anchor', 'title', 'topicTitle');
        expect(res.body.sources[0].slug).to.equal('flights-and-roster');
        expect(res.body.sources[0].anchor).to.equal('training-check-in');
        expect(res.body.sources[0].title).to.equal('Training check-in');
        expect(res.body.sources[0].topicTitle).to.equal('Flights and the flight roster');
        expect(res.body.links).to.be.an('array').that.is.not.empty;
        expect(res.body.links[0]).to.include.keys('label', 'route');
        expect(res.body.links[0].route).to.equal('/search-flights');
        expect(res.body.links[0].label).to.be.a('string').and.not.empty;
    });

    it('sends every section marker, caller roles and permissions, and omits email and name', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const user = userFor(['READ'], {
            email: 'volunteer@example.org',
            firstName: 'FixtureFirst',
            lastName: 'FixtureLast'
        });
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user
        }), createRes());

        expect(generateJson.calledOnce).to.equal(true);
        const prompt = generateJson.firstCall.args[0];
        const combined = `${prompt.systemInstruction}\n${prompt.userText}`;
        for (const marker of [
            '[section overview#overview]',
            '[section overview#why-we-are-here]',
            '[section flights-and-roster#flights-and-roster]',
            '[section flights-and-roster#training-check-in]',
            '[section getting-help#getting-help]'
        ]) {
            expect(combined, marker).to.include(marker);
        }
        expect(combined).to.include('READ');
        expect(combined).to.include('records:read');
        expect(combined).to.not.include('volunteer@example.org');
        expect(combined).to.not.include('FixtureFirst');
        expect(combined).to.not.include('FixtureLast');
    });

    it('includes a valid allowlisted currentRoute in the prompt', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        await handler(createReq({
            body: {
                question: 'How do I check in guardians for training?',
                currentRoute: '/flights/details'
            },
            user: userFor(['READ'])
        }), createRes());

        const prompt = generateJson.firstCall.args[0];
        expect(`${prompt.systemInstruction}\n${prompt.userText}`).to.include('/flights/details');
    });

    it('omits an unknown currentRoute from the Vertex prompt', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: {
                question: 'How do I check in guardians for training?',
                currentRoute: '/not-a-real-app-route'
            },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(generateJson.calledOnce).to.equal(true);
        const prompt = generateJson.firstCall.args[0];
        expect(`${prompt.systemInstruction}\n${prompt.userText}`).to.not.include('/not-a-real-app-route');
    });

    it('includes history in the user text, oldest first', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        await handler(createReq({
            body: {
                question: 'How do I check in guardians for training?',
                history: [
                    { question: 'Where is the flight roster?', answer: 'Open Flights, then pick a flight.' },
                    { question: 'What does Training show?', answer: 'Training lists guardians for check-in.' }
                ]
            },
            user: userFor(['READ'])
        }), createRes());

        const userText = generateJson.firstCall.args[0].userText;
        const first = userText.indexOf('Where is the flight roster?');
        const second = userText.indexOf('What does Training show?');
        const current = userText.indexOf('How do I check in guardians for training?');
        expect(first).to.be.at.least(0);
        expect(second).to.be.above(first);
        expect(current).to.be.above(second);
        expect(userText).to.include('User:');
        expect(userText).to.include('Assistant:');
    });

    it('drops unknown source ids and unknown routes, removes duplicates, and keeps at most 3 of each', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            sources: [
                'flights-and-roster#training-check-in',
                'missing-topic#nope',
                'flights-and-roster#training-check-in',
                'overview#overview',
                'overview#why-we-are-here',
                'getting-help#getting-help'
            ],
            links: [
                '/search-flights',
                '/not-a-real-app-route',
                '/search-flights',
                '/flights',
                '/flights/details',
                '/dashboard'
            ]
        })));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['FULL'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.sources).to.have.lengthOf.at.most(3);
        expect(res.body.sources.map((item) => `${item.slug}#${item.anchor}`)).to.deep.equal([
            'flights-and-roster#training-check-in',
            'overview#overview',
            'overview#why-we-are-here'
        ]);
        expect(res.body.links).to.have.lengthOf.at.most(3);
        expect(res.body.links.map((item) => item.route)).to.deep.equal([
            '/search-flights',
            '/flights',
            '/flights/details'
        ]);
    });

    it('drops links to routes the user lacks permission for', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            links: ['/review/applications', '/search-flights']
        })));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I review applications?' },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.links.map((item) => item.route)).to.deep.equal(['/search-flights']);
    });

    it('strips URLs written inside answer', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            answer: 'Open Flights at https://example.invalid/help and then Training.'
        })));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.answer).to.not.include('https://example.invalid/help');
        expect(res.body.answer).to.not.match(/https?:\/\//);
    });

    it('strips markdown links and bare URLs without collapsing paragraph breaks', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            answer: '1. Open [Flights](https://example.invalid/flights)\n\n2. Tap Training.\nhttps://example.invalid/extra'
        })));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.answer).to.include('1. Open Flights');
        expect(res.body.answer).to.include('\n\n2. Tap Training.');
        expect(res.body.answer).to.not.match(/https?:\/\//);
        expect(res.body.answer).to.not.include(']( ');
    });

    it('passes answered:false through with the getting-help source if cited', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            answer: 'I do not have that in the help docs.',
            answered: false,
            sources: ['getting-help#getting-help'],
            links: []
        })));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I file taxes?' },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.answered).to.equal(false);
        expect(res.body.sources).to.deep.equal([{
            slug: 'getting-help',
            anchor: 'getting-help',
            title: 'If you need a hand',
            topicTitle: 'If you need a hand'
        }]);
    });

    it('still returns the answer with empty sources when answered is true but no valid source remains', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            sources: ['missing-topic#nope']
        })));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res = createRes();
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.answered).to.equal(true);
        expect(res.body.sources).to.deep.equal([]);
        expect(res.body.answer).to.be.a('string').and.not.empty;
    });

    it('returns 429 when the budget is exhausted, 502 on invalid model output, 503 on Vertex failure, and 500 on unexpected error', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        const { VertexAiError } = await import('../utils/vertex_ai.js');
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const auditLog = sinon.stub();

        const budgetHandler = createPostHelpAsk({
            generateJson: sinon.stub(),
            docs,
            budget: {
                canSpend: sinon.stub().returns({ allowed: false, reason: 'Daily AI cost cap reached' }),
                record: sinon.stub()
            },
            auditLog
        });
        const res429 = createRes();
        await budgetHandler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res429);
        expect(res429.statusCode).to.equal(429);

        const badJsonHandler = createPostHelpAsk({
            generateJson: sinon.stub().rejects(new VertexAiError('Bad JSON', 'INVALID_RESPONSE')),
            docs,
            budget: allowedBudget(),
            auditLog
        });
        const res502 = createRes();
        await badJsonHandler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res502);
        expect(res502.statusCode).to.equal(502);

        for (const parsed of [
            { answered: true, sources: [], links: [] },
            { answer: '', answered: true, sources: [], links: [] },
            { answer: '   ', answered: true, sources: [], links: [] }
        ]) {
            const missingAnswerHandler = createPostHelpAsk({
                generateJson: sinon.stub().resolves(vertexHelpResult(parsed)),
                docs,
                budget: allowedBudget(),
                auditLog
            });
            const missingRes = createRes();
            await missingAnswerHandler(createReq({
                body: { question: 'How do I check in guardians for training?' },
                user: userFor(['READ'])
            }), missingRes);
            expect(missingRes.statusCode, JSON.stringify(parsed)).to.equal(502);
        }

        for (const code of ['UNAVAILABLE', 'TIMEOUT', 'CONFIG_ERROR']) {
            const unavailHandler = createPostHelpAsk({
                generateJson: sinon.stub().rejects(new VertexAiError('Down', code)),
                docs,
                budget: allowedBudget(),
                auditLog
            });
            const res503 = createRes();
            await unavailHandler(createReq({
                body: { question: 'How do I check in guardians for training?' },
                user: userFor(['READ'])
            }), res503);
            expect(res503.statusCode, code).to.equal(503);
        }

        const crashHandler = createPostHelpAsk({
            generateJson: sinon.stub().rejects(new Error('unexpected boom')),
            docs,
            budget: allowedBudget(),
            auditLog
        });
        const res500 = createRes();
        await crashHandler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res500);
        expect(res500.statusCode).to.equal(500);
    });

    it('logs VertexAiError code and status before returning 502 or 503', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        const { VertexAiError } = await import('../utils/vertex_ai.js');
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const errorLog = sinon.stub(console, 'error');

        const invalidHandler = createPostHelpAsk({
            generateJson: sinon.stub().rejects(new VertexAiError('Bad JSON', 'INVALID_RESPONSE', { status: 400 })),
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res502 = createRes();
        await invalidHandler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res502);
        expect(res502.statusCode).to.equal(502);
        expect(errorLog.called).to.equal(true);
        expect(errorLog.getCalls().some((call) => (
            String(call.args[0]).includes('Vertex AI error:')
            && call.args.includes('INVALID_RESPONSE')
            && call.args.includes(400)
        ))).to.equal(true);

        errorLog.resetHistory();
        const timeoutHandler = createPostHelpAsk({
            generateJson: sinon.stub().rejects(new VertexAiError('Timed out', 'TIMEOUT', { status: 504 })),
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const res503 = createRes();
        await timeoutHandler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), res503);
        expect(res503.statusCode).to.equal(503);
        expect(errorLog.getCalls().some((call) => (
            String(call.args[0]).includes('Vertex AI error:')
            && call.args.includes('TIMEOUT')
            && call.args.includes(504)
        ))).to.equal(true);
    });

    it('records timeout, config_error, and unavailable as distinct audit outcomes', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        const { VertexAiError } = await import('../utils/vertex_ai.js');
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();

        for (const [code, outcome] of [
            ['UNAVAILABLE', 'unavailable'],
            ['TIMEOUT', 'timeout'],
            ['CONFIG_ERROR', 'config_error']
        ]) {
            const lines = [];
            const handler = createPostHelpAsk({
                generateJson: sinon.stub().rejects(new VertexAiError('Down', code)),
                docs,
                budget: allowedBudget(),
                auditLog: (payload) => {
                    lines.push(payload);
                }
            });
            const res = createRes();
            await handler(createReq({
                body: { question: 'How do I check in guardians for training?' },
                user: userFor(['READ'])
            }), res);
            expect(res.statusCode, code).to.equal(503);
            expect(lines, code).to.have.length(1);
            expect(lines[0].outcome, code).to.equal(outcome);
        }
    });

    it('does not reorder req.user.authorizationRoles when building the help prompt', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const user = userFor(['REVIEW', 'READ']);
        const originalRoles = [...user.authorizationRoles];
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user
        }), createRes());
        expect(user.authorizationRoles).to.deep.equal(originalRoles);
        expect(generateJson.firstCall.args[0].systemInstruction).to.include('"READ"');
        expect(generateJson.firstCall.args[0].systemInstruction).to.include('"REVIEW"');
    });

    it('mounts POST /help/ask without dbSession and does not call CouchDB', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        global.fetch = sinon.stub();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), createRes());
        expect(global.fetch.called).to.equal(false);

        const route = app._router.stack.find((layer) => (
            layer.route && layer.route.path === '/help/ask' && layer.route.methods.post
        ));
        expect(route, 'POST /help/ask is mounted').to.exist;
        expect(route.route.stack.some((layer) => layer.handle === dbSession)).to.equal(false);
        const jsonIndex = app._router.stack.findIndex((layer) => !layer.route && layer.handle?.name === 'jsonParser');
        const routeIndex = app._router.stack.findIndex((layer) => layer === route);
        expect(routeIndex).to.be.greaterThan(jsonIndex);
    });

    it('writes an ai_help_ask audit line, scrubs SSNs from the question, and does not log the answer', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
            answer: 'Secret answer text that must not be logged.'
        }), { cachedTokens: 400 }));
        const lines = [];
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: (payload) => {
                lines.push(payload);
            }
        });
        await handler(createReq({
            body: {
                question: 'How do I check in guardians for training?',
                currentRoute: '/flights/details'
            },
            user: userFor(['READ'])
        }), createRes());

        expect(lines).to.have.length(1);
        expect(lines[0].event).to.equal('ai_help_ask');
        expect(lines[0].outcome).to.equal('success');
        expect(lines[0].question).to.equal('How do I check in guardians for training?');
        expect(lines[0].currentRoute).to.equal('/flights/details');
        expect(lines[0].sourceCount).to.equal(1);
        expect(lines[0].linkCount).to.equal(1);
        expect(lines[0].cachedTokens).to.equal(400);
        expect(JSON.stringify(lines[0])).to.not.include('Secret answer text that must not be logged.');
        expect(lines[0]).to.not.have.property('answer');

        const unansweredLines = [];
        const unanswered = createPostHelpAsk({
            generateJson: sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer({
                answer: 'I do not have that in the help docs.',
                answered: false,
                sources: ['getting-help#getting-help'],
                links: []
            }), { cachedTokens: 12 })),
            docs,
            budget: allowedBudget(),
            auditLog: (payload) => {
                unansweredLines.push(payload);
            }
        });
        await unanswered(createReq({
            body: { question: 'How do I file taxes?' },
            user: userFor(['READ'])
        }), createRes());
        expect(unansweredLines).to.have.length(1);
        expect(unansweredLines[0].event).to.equal('ai_help_ask');
        expect(unansweredLines[0].outcome).to.equal('not_answered');
        expect(unansweredLines[0].sourceCount).to.equal(1);
        expect(unansweredLines[0].linkCount).to.equal(0);
        expect(unansweredLines[0].cachedTokens).to.equal(12);

        const { logAiAuditEvent } = await import('../utils/ai_audit.js');
        const auditLines = [];
        logAiAuditEvent({
            event: 'ai_help_ask',
            userEmail: 'volunteer@example.org',
            question: 'check in 123-45-6789',
            outcome: 'success'
        }, {
            log: (line) => auditLines.push(line)
        });
        expect(auditLines[0]).to.include('[REDACTED_SSN]');
        expect(auditLines[0]).to.not.include('123-45-6789');
    });

    it('keeps interpret audit lines and behavior unchanged', async () => {
        const { logAiAuditEvent } = await import('../utils/ai_audit.js');
        const lines = [];
        const entry = logAiAuditEvent({
            event: 'ai_search_interpret',
            userEmail: 'volunteer@example.org',
            question: 'find records in the sample city',
            structured: { types: ['Veteran'], text: '', conditions: [] },
            droppedCount: 0,
            outcome: 'success',
            model: 'gemini-2.5-flash',
            promptTokens: 1500,
            outputTokens: 120,
            thoughtsTokens: 0,
            estimatedCostUsd: 0.00075,
            latencyMs: 412
        }, {
            log: (line) => lines.push(line)
        });
        expect(entry.event).to.equal('ai_search_interpret');
        expect(entry).to.not.have.property('currentRoute');
        expect(entry).to.not.have.property('sourceCount');
        expect(entry).to.not.have.property('linkCount');
        expect(JSON.parse(lines[0]).event).to.equal('ai_search_interpret');
    });

    it('returns 403 on Cloud Run for a signed-in user with no permissions and does not call Vertex', async () => {
        await loadHelpRoutes();
        process.env.K_SERVICE = 'sshf-api';
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';
        process.env.AI_HELP_ENABLED = 'true';
        const generateJson = sinon.stub();
        global.fetch = sinon.stub();

        const route = app._router.stack.find((layer) => (
            layer.route && layer.route.path === '/help/ask' && layer.route.methods.post
        ));
        expect(route, 'POST /help/ask is mounted').to.exist;
        const gate = route.route.stack[1].handle;
        const res = createRes();
        let nextCalled = false;
        gate({ user: { authorizationRoles: [], permissions: [] } }, res, () => {
            nextCalled = true;
        });
        expect(nextCalled).to.equal(false);
        expect(res.statusCode).to.equal(403);
        expect(generateJson.called).to.equal(false);
        expect(global.fetch.called).to.equal(false);
    });

    it('lets each of READ, WRITE, FULL, MEDICAL, and REVIEW pass the access gate', async () => {
        await loadHelpRoutes();
        delete process.env.K_SERVICE;
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';
        process.env.AUTHZ_ROLE_WRITE_GROUPS = 'write-group@example.org';
        process.env.AUTHZ_ROLE_FULL_GROUPS = 'full-group@example.org';
        process.env.AUTHZ_ROLE_MEDICAL_GROUPS = 'medical-group@example.org';
        process.env.AUTHZ_ROLE_REVIEW_GROUPS = 'review-group@example.org';

        const route = app._router.stack.find((layer) => (
            layer.route && layer.route.path === '/help/ask' && layer.route.methods.post
        ));
        expect(route, 'POST /help/ask is mounted').to.exist;
        const gate = route.route.stack[1].handle;
        for (const role of ['READ', 'WRITE', 'FULL', 'MEDICAL', 'REVIEW']) {
            const res = createRes();
            let nextCalled = false;
            gate({ user: userFor([role]) }, res, () => {
                nextCalled = true;
            });
            expect(nextCalled, role).to.equal(true);
        }
    });

    it('keeps the static prompt prefix through the docs identical for different users and routes', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });

        await handler(createReq({
            body: {
                question: 'How do I check in guardians for training?',
                currentRoute: '/flights/details'
            },
            user: userFor(['READ'])
        }), createRes());
        await handler(createReq({
            body: {
                question: 'How do I review applications?',
                currentRoute: '/review/applications'
            },
            user: userFor(['REVIEW'])
        }), createRes());

        const first = generateJson.firstCall.args[0].systemInstruction;
        const second = generateJson.secondCall.args[0].systemInstruction;
        const marker = '[section getting-help#getting-help]';
        const firstEnd = first.indexOf(marker);
        const secondEnd = second.indexOf(marker);
        expect(firstEnd).to.be.at.least(0);
        expect(secondEnd).to.equal(firstEnd);
        expect(first.slice(0, firstEnd + marker.length)).to.equal(second.slice(0, secondEnd + marker.length));

        const firstTail = first.slice(firstEnd + marker.length);
        const secondTail = second.slice(secondEnd + marker.length);
        expect(firstTail).to.include('READ');
        expect(secondTail).to.include('REVIEW');
        expect(firstTail).to.include('/flights/details');
        expect(secondTail).to.include('/review/applications');
        expect(first.slice(0, firstEnd)).to.not.include('roles:');
        expect(second.slice(0, secondEnd)).to.not.include('roles:');
    });

    it('calls Vertex with maxOutputTokens 2048 and a 30000 ms timeout, honoring a valid VERTEX_TIMEOUT_MS', async () => {
        const { createPostHelpAsk } = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        delete process.env.VERTEX_TIMEOUT_MS;
        const docs = await loadFixtureDocs();
        const generateJson = sinon.stub().resolves(vertexHelpResult(defaultHelpAnswer()));
        const handler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        await handler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), createRes());
        expect(generateJson.firstCall.args[0].maxOutputTokens).to.equal(2048);
        expect(generateJson.firstCall.args[0].timeoutMs).to.equal(30000);

        process.env.VERTEX_TIMEOUT_MS = '12000';
        const overrideHandler = createPostHelpAsk({
            generateJson,
            docs,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        await overrideHandler(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), createRes());
        expect(generateJson.secondCall.args[0].timeoutMs).to.equal(12000);
        expect(generateJson.secondCall.args[0].maxOutputTokens).to.equal(2048);
    });

    it('returns 503 on every help handler when docs are unavailable and does not call Vertex', async () => {
        const help = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'true';
        const generateJson = sinon.stub();
        const ask = help.createPostHelpAsk({
            generateJson,
            docs: null,
            budget: allowedBudget(),
            auditLog: sinon.stub()
        });
        const askRes = createRes();
        await ask(createReq({
            body: { question: 'How do I check in guardians for training?' },
            user: userFor(['READ'])
        }), askRes);
        expect(askRes.statusCode).to.equal(503);
        expect(askRes.body).to.deep.equal({ error: 'Help docs are unavailable' });
        expect(generateJson.called).to.equal(false);

        for (const name of ['getHelpDocs', 'getHelpDoc', 'getHelpAsset']) {
            expect(help[name], name).to.be.a('function');
            const handler = help[`create${name[0].toUpperCase()}${name.slice(1)}`]
                ? help[`create${name[0].toUpperCase()}${name.slice(1)}`]({ docs: null })
                : help[name];
            const res = createRes();
            await handler(createReq({
                user: userFor(['READ']),
                params: { slug: 'overview', file: 'sample-figure.png' }
            }), res);
            expect(res.statusCode, name).to.equal(503);
            expect(res.body, name).to.deep.equal({ error: 'Help docs are unavailable' });
        }
    });
});
