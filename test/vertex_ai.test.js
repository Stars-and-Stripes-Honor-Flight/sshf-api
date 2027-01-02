/**
 * Vertex AI REST client & compact catalog prompt contract (issue #174).
 *
 * utils/vertex_ai.js exports:
 * - DEFAULT_VERTEX_LOCATION ('global')
 * - DEFAULT_VERTEX_MODEL ('gemini-3.1-flash-lite')
 * - VertexAiError
 * - buildCompactCatalogPrompt(catalog?)
 * - INTERPRET_RESPONSE_SCHEMA
 * - buildInterpretSystemInstruction(options?)
 * - generateVertexJson(options)
 * - interpretSearchQuestion(options)
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { buildSearchCatalog } from '../models/search_catalog.js';

async function loadVertexAi() {
    let mod;
    try {
        mod = await import('../utils/vertex_ai.js');
    } catch (error) {
        expect.fail(`utils/vertex_ai.js is not implemented (${error.message})`);
    }
    expect(mod.DEFAULT_VERTEX_LOCATION, 'DEFAULT_VERTEX_LOCATION').to.equal('global');
    expect(mod.DEFAULT_VERTEX_MODEL, 'DEFAULT_VERTEX_MODEL').to.equal('gemini-3.1-flash-lite');
    expect(mod.VertexAiError, 'VertexAiError').to.be.a('function');
    expect(mod.buildCompactCatalogPrompt, 'buildCompactCatalogPrompt').to.be.a('function');
    expect(mod.INTERPRET_RESPONSE_SCHEMA, 'INTERPRET_RESPONSE_SCHEMA').to.be.an('object');
    expect(mod.buildInterpretSystemInstruction, 'buildInterpretSystemInstruction').to.be.a('function');
    expect(mod.generateVertexJson, 'generateVertexJson').to.be.a('function');
    expect(mod.interpretSearchQuestion, 'interpretSearchQuestion').to.be.a('function');
    return mod;
}

function assertNoEmptyObjectSchemas(node, path = 'root') {
    if (!node || typeof node !== 'object') {
        return;
    }
    if (node.type === 'OBJECT') {
        expect(node.properties, `${path} OBJECT must define properties`).to.be.an('object');
        expect(Object.keys(node.properties).length, `${path} OBJECT properties non-empty`).to.be.greaterThan(0);
    }
    for (const [key, child] of Object.entries(node)) {
        if (child && typeof child === 'object') {
            assertNoEmptyObjectSchemas(child, `${path}.${key}`);
        }
    }
}

describe('Vertex AI client utility', () => {
    afterEach(() => {
        sinon.restore();
    });

    it('builds a compact catalog prompt covering all 127 catalog fields in under 10 KB', async () => {
        const { buildCompactCatalogPrompt } = await loadVertexAi();
        const catalog = buildSearchCatalog();
        const prompt = buildCompactCatalogPrompt(catalog);

        expect(prompt).to.be.a('string');
        expect(Buffer.byteLength(prompt, 'utf8')).to.be.below(10000);
        for (const field of catalog.fields) {
            expect(prompt, `missing field ${field.field}`).to.include(field.field);
        }
        expect(prompt).to.include('NONE_EMPTY_FIELDS');
        expect(prompt).to.include('operatorsByType');
    });

    it('defines typed condition value slots in INTERPRET_RESPONSE_SCHEMA with no empty OBJECT schemas', async () => {
        const { INTERPRET_RESPONSE_SCHEMA } = await loadVertexAi();
        assertNoEmptyObjectSchemas(INTERPRET_RESPONSE_SCHEMA);

        const itemProps = INTERPRET_RESPONSE_SCHEMA.properties.conditions.items.properties;
        expect(itemProps).to.include.all.keys(
            'field',
            'op',
            'stringValue',
            'numberValue',
            'booleanValue',
            'stringValues',
            'rangeStart',
            'rangeEnd'
        );
    });

    it('encodes Honor Flight domain rules and optional flight context in system instruction', async () => {
        const { buildInterpretSystemInstruction } = await loadVertexAi();
        const prompt = buildInterpretSystemInstruction({
            flights: [{ name: 'F23', flight_date: '2026-11-04' }]
        });

        expect(prompt).to.match(/1\s*=?\s*Red/i);
        expect(prompt).to.match(/2\s*=?\s*White/i);
        expect(prompt).to.match(/3\s*=?\s*Blue/i);
        expect(prompt).to.match(/4\s*=?\s*Green/i);
        expect(prompt).to.match(/5\s*=?\s*Gold/i);
        expect(prompt).to.include('Medical Team');
        expect(prompt).to.include('crew.crew_position');
        expect(prompt).to.include('F23');
        expect(prompt).to.include('2026-11-04');
    });

    it('calls regional Vertex REST generateContent with thinkingBudget 0 and parses JSON + usage', async () => {
        const { generateVertexJson, INTERPRET_RESPONSE_SCHEMA } = await loadVertexAi();
        const fetchStub = sinon.stub().resolves({
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    text: JSON.stringify({
                                        types: ['Veteran'],
                                        text: '',
                                        conditions: [
                                            { field: 'address.city', op: 'equals', stringValue: 'Racine' }
                                        ],
                                        explanation: 'Veterans from Racine.',
                                        unsupported: []
                                    })
                                }
                            ]
                        }
                    }
                ],
                usageMetadata: {
                    promptTokenCount: 1400,
                    candidatesTokenCount: 95,
                    thoughtsTokenCount: 0,
                    totalTokenCount: 1495
                }
            })
        });

        const result = await generateVertexJson({
            projectId: 'sshf-api-dev',
            location: 'us-central1',
            model: 'gemini-2.5-flash',
            systemInstruction: 'System prompt',
            userText: 'veterans from Racine',
            responseSchema: INTERPRET_RESPONSE_SCHEMA,
            getAccessToken: async () => 'adc-test-token',
            fetch: fetchStub
        });

        expect(fetchStub.calledOnce).to.equal(true);
        const [url, init] = fetchStub.firstCall.args;
        expect(url).to.equal(
            'https://us-central1-aiplatform.googleapis.com/v1/projects/sshf-api-dev/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent'
        );
        expect(init.method).to.equal('POST');
        expect(init.headers.Authorization).to.equal('Bearer adc-test-token');

        const body = JSON.parse(init.body);
        expect(body.generationConfig.responseMimeType).to.equal('application/json');
        expect(body.generationConfig.temperature).to.equal(0.1);
        expect(body.generationConfig.thinkingConfig).to.deep.equal({ thinkingBudget: 0 });
        expect(body.generationConfig.responseSchema).to.deep.equal(INTERPRET_RESPONSE_SCHEMA);

        expect(result.parsed.types).to.deep.equal(['Veteran']);
        expect(result.usage).to.deep.equal({
            promptTokens: 1400,
            outputTokens: 95,
            thoughtsTokens: 0,
            totalTokens: 1495,
            cachedTokens: 0
        });
        expect(result.model).to.equal('gemini-2.5-flash');
        expect(result.location).to.equal('us-central1');
    });

    it('uses the global aiplatform.googleapis.com host with default location and model', async () => {
        const { generateVertexJson, INTERPRET_RESPONSE_SCHEMA } = await loadVertexAi();
        const fetchStub = sinon.stub().resolves({
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    text: JSON.stringify({
                                        types: ['Veteran'],
                                        text: '',
                                        conditions: [],
                                        explanation: 'All veterans.',
                                        unsupported: []
                                    })
                                }
                            ]
                        }
                    }
                ]
            })
        });

        const result = await generateVertexJson({
            projectId: 'sshf-api-dev',
            env: {},
            systemInstruction: 'System prompt',
            userText: 'all veterans',
            responseSchema: INTERPRET_RESPONSE_SCHEMA,
            getAccessToken: async () => 'adc-test-token',
            fetch: fetchStub
        });

        expect(fetchStub.calledOnce).to.equal(true);
        expect(fetchStub.firstCall.args[0]).to.equal(
            'https://aiplatform.googleapis.com/v1/projects/sshf-api-dev/locations/global/publishers/google/models/gemini-3.1-flash-lite:generateContent'
        );
        expect(result.location).to.equal('global');
        expect(result.model).to.equal('gemini-3.1-flash-lite');
    });

    it('maps missing config, upstream errors, timeouts, and malformed JSON to VertexAiError codes', async () => {
        const { generateVertexJson, VertexAiError, INTERPRET_RESPONSE_SCHEMA } = await loadVertexAi();

        const runWith = (overrides) => generateVertexJson({
            projectId: 'sshf-api-dev',
            systemInstruction: 'sys',
            userText: 'q',
            responseSchema: INTERPRET_RESPONSE_SCHEMA,
            getAccessToken: async () => 'tok',
            ...overrides
        });

        const expectCode = async (promise, expectedCode) => {
            let caught;
            try {
                await promise;
            } catch (error) {
                caught = error;
            }
            expect(caught, expectedCode).to.be.an.instanceOf(VertexAiError);
            expect(caught.code).to.equal(expectedCode);
        };

        await expectCode(runWith({ projectId: '', env: {} }), 'CONFIG_ERROR');

        await expectCode(runWith({
            fetch: sinon.stub().resolves({
                ok: false,
                status: 503,
                text: async () => 'Service Unavailable'
            })
        }), 'UNAVAILABLE');

        await expectCode(runWith({
            fetch: sinon.stub().rejects(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        }), 'TIMEOUT');

        await expectCode(runWith({
            fetch: sinon.stub().resolves({
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{ content: { parts: [{ text: '{not json' }] } }]
                })
            })
        }), 'INVALID_RESPONSE');
    });
});
