/**
 * Vertex usage, timeout defaults, and thinking config for help (issue #250, items 38–39, 46).
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { loadModule } from './help_helpers.js';

async function loadVertex() {
    const mod = await loadModule('../utils/vertex_ai.js', 'utils/vertex_ai.js');
    expect(mod.generateVertexJson, 'generateVertexJson').to.be.a('function');
    expect(mod.interpretSearchQuestion, 'interpretSearchQuestion').to.be.a('function');
    return mod;
}

function jsonFetchStub(payloadText, usageMetadata) {
    return sinon.stub().resolves({
        ok: true,
        status: 200,
        json: async () => ({
            candidates: [{ content: { parts: [{ text: payloadText }] } }],
            usageMetadata
        })
    });
}

describe('Help Vertex generation settings', () => {
    afterEach(() => {
        sinon.restore();
    });

    it('returns cachedTokens from usage metadata, or 0 when absent', async () => {
        const { generateVertexJson } = await loadVertex();
        const withCache = await generateVertexJson({
            projectId: 'sshf-api-dev',
            model: 'gemini-2.5-flash',
            systemInstruction: 'System prompt',
            userText: 'How do I open Flights?',
            getAccessToken: async () => 'adc-test-token',
            fetch: jsonFetchStub(JSON.stringify({ answer: 'Open Flights.' }), {
                promptTokenCount: 1400,
                candidatesTokenCount: 95,
                thoughtsTokenCount: 0,
                totalTokenCount: 1495,
                cachedContentTokenCount: 1100
            })
        });
        expect(withCache.usage.cachedTokens).to.equal(1100);
        expect(withCache.usage.promptTokens).to.equal(1400);
        expect(withCache.usage.totalTokens).to.equal(1495);

        const withoutCache = await generateVertexJson({
            projectId: 'sshf-api-dev',
            model: 'gemini-2.5-flash',
            systemInstruction: 'System prompt',
            userText: 'How do I open Flights?',
            getAccessToken: async () => 'adc-test-token',
            fetch: jsonFetchStub(JSON.stringify({ answer: 'Open Flights.' }), {
                promptTokenCount: 1400,
                candidatesTokenCount: 95,
                thoughtsTokenCount: 0,
                totalTokenCount: 1495
            })
        });
        expect(withoutCache.usage.cachedTokens).to.equal(0);
    });

    it('keeps interpret defaults at 1024 output tokens and the existing timeout', async () => {
        const { interpretSearchQuestion, INTERPRET_RESPONSE_SCHEMA } = await loadVertex();
        const fetchStub = jsonFetchStub(JSON.stringify({
            types: ['Veteran'],
            text: '',
            conditions: [],
            explanation: 'All veterans.',
            unsupported: []
        }), {
            promptTokenCount: 10,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 0,
            totalTokenCount: 15
        });

        await interpretSearchQuestion({
            question: 'all veterans',
            projectId: 'sshf-api-dev',
            model: 'gemini-2.5-flash',
            getAccessToken: async () => 'adc-test-token',
            fetch: fetchStub,
            responseSchema: INTERPRET_RESPONSE_SCHEMA
        });

        const body = JSON.parse(fetchStub.firstCall.args[1].body);
        expect(body.generationConfig.maxOutputTokens).to.equal(1024);
    });

    it('sends only thinkingLevel MINIMAL for Gemini 3 help and interpret requests', async () => {
        const { generateVertexJson, interpretSearchQuestion } = await loadVertex();
        const helpFetch = jsonFetchStub(JSON.stringify({
            answer: 'Open Flights.',
            answered: true,
            sources: [],
            links: []
        }), {
            promptTokenCount: 10,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 0,
            totalTokenCount: 15
        });
        await generateVertexJson({
            projectId: 'sshf-api-dev',
            model: 'gemini-3.1-flash-lite',
            systemInstruction: 'Help system',
            userText: 'How do I open Flights?',
            maxOutputTokens: 2048,
            getAccessToken: async () => 'adc-test-token',
            fetch: helpFetch
        });
        const helpConfig = JSON.parse(helpFetch.firstCall.args[1].body).generationConfig.thinkingConfig;
        expect(helpConfig).to.deep.equal({ thinkingLevel: 'MINIMAL' });
        expect(helpConfig).to.not.have.property('thinkingBudget');

        const interpretFetch = jsonFetchStub(JSON.stringify({
            types: ['Veteran'],
            text: '',
            conditions: [],
            explanation: 'All veterans.',
            unsupported: []
        }), {
            promptTokenCount: 10,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 0,
            totalTokenCount: 15
        });
        await interpretSearchQuestion({
            question: 'all veterans',
            projectId: 'sshf-api-dev',
            model: 'gemini-3.1-flash-lite',
            getAccessToken: async () => 'adc-test-token',
            fetch: interpretFetch
        });
        const interpretConfig = JSON.parse(interpretFetch.firstCall.args[1].body).generationConfig.thinkingConfig;
        expect(interpretConfig).to.deep.equal({ thinkingLevel: 'MINIMAL' });
        expect(interpretConfig).to.not.have.property('thinkingBudget');
    });

    it('keeps thinkingBudget for Gemini 2.5 and never sends both thinking fields', async () => {
        const { generateVertexJson } = await loadVertex();
        const fetchStub = jsonFetchStub(JSON.stringify({ answer: 'Open Flights.' }), {
            promptTokenCount: 10,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 0,
            totalTokenCount: 15
        });
        await generateVertexJson({
            projectId: 'sshf-api-dev',
            model: 'gemini-2.5-flash',
            systemInstruction: 'Help system',
            userText: 'How do I open Flights?',
            getAccessToken: async () => 'adc-test-token',
            fetch: fetchStub
        });
        const thinkingConfig = JSON.parse(fetchStub.firstCall.args[1].body).generationConfig.thinkingConfig;
        expect(thinkingConfig).to.deep.equal({ thinkingBudget: 0 });
        expect(thinkingConfig).to.not.have.property('thinkingLevel');
    });
});
