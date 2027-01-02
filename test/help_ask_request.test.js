/**
 * POST /help/ask request model contract (issue #250, plan items 6–10).
 *
 * models/help_ask_request.js exports:
 * - MAX_QUESTION_LENGTH (500)
 * - MAX_HISTORY (3)
 * - MAX_HISTORY_ANSWER_LENGTH (2000)
 * - HelpAskRequest
 */
import { expect } from 'chai';
import { loadModule } from './help_helpers.js';

async function loadRequestModel() {
    const mod = await loadModule('../models/help_ask_request.js', 'models/help_ask_request.js');
    expect(mod.HelpAskRequest, 'HelpAskRequest').to.be.a('function');
    expect(mod.MAX_QUESTION_LENGTH, 'MAX_QUESTION_LENGTH').to.equal(500);
    expect(mod.MAX_HISTORY, 'MAX_HISTORY').to.equal(3);
    expect(mod.MAX_HISTORY_ANSWER_LENGTH, 'MAX_HISTORY_ANSWER_LENGTH').to.equal(2000);
    return mod;
}

describe('HelpAskRequest model', () => {
    it('accepts a minimal { question } and trims it', async () => {
        const { HelpAskRequest } = await loadRequestModel();
        const req = new HelpAskRequest({
            question: '  How do I check in guardians for training?  '
        });
        expect(req.question).to.equal('How do I check in guardians for training?');
        expect(req.history ?? []).to.deep.equal([]);
    });

    it('rejects missing, empty, non-string, overlong, unknown-key, and control-character questions', async () => {
        const { HelpAskRequest } = await loadRequestModel();
        for (const body of [null, 'text', ['question'], 42]) {
            expect(() => new HelpAskRequest(body)).to.throw(/Validation failed:/);
        }
        expect(() => new HelpAskRequest({
            question: 'How do I open Flights?',
            extra: true
        })).to.throw(/Validation failed:.*unknown/i);

        for (const question of [undefined, null, 123, '', '   ', 'x'.repeat(501), 'bad\u0007question']) {
            expect(() => new HelpAskRequest({ question }), String(question)).to.throw(/Validation failed:/);
        }
        const maxOk = new HelpAskRequest({ question: 'x'.repeat(500) });
        expect(maxOk.question).to.have.length(500);
    });

    it('rejects SSNs in the question or any history entry without echoing the SSN', async () => {
        const { HelpAskRequest } = await loadRequestModel();
        const samples = [
            { question: 'check in volunteer 123-45-6789' },
            { question: 'social security 123456789' },
            {
                question: 'How do I check in?',
                history: [{ question: 'ssn 123-45-6789', answer: 'Open Flights.' }]
            },
            {
                question: 'How do I check in?',
                history: [{ question: 'Where is the roster?', answer: 'Use 123-45-6789' }]
            }
        ];
        for (const payload of samples) {
            let caught;
            try {
                new HelpAskRequest(payload);
            } catch (error) {
                caught = error;
            }
            expect(caught, JSON.stringify(payload)).to.be.an('error');
            expect(caught.message).to.match(/^Validation failed:/);
            expect(caught.message).to.match(/SSN/i);
            expect(caught.message).to.not.include('123-45-6789');
            expect(caught.message).to.not.include('123456789');
        }
    });

    it('rejects history over 3 entries or over length limits', async () => {
        const { HelpAskRequest, MAX_HISTORY } = await loadRequestModel();
        const tooMany = Array.from({ length: MAX_HISTORY + 1 }, (_, index) => ({
            question: `Question ${index + 1}?`,
            answer: `Answer ${index + 1}.`
        }));
        expect(() => new HelpAskRequest({
            question: 'How do I check in?',
            history: tooMany
        })).to.throw(/Validation failed:/);

        expect(() => new HelpAskRequest({
            question: 'How do I check in?',
            history: [{ question: 'x'.repeat(501), answer: 'Open Flights.' }]
        })).to.throw(/Validation failed:/);

        expect(() => new HelpAskRequest({
            question: 'How do I check in?',
            history: [{ question: 'Where is the roster?', answer: 'y'.repeat(2001) }]
        })).to.throw(/Validation failed:/);
    });

    it('strips a query string from currentRoute and ignores an unknown route', async () => {
        const { HelpAskRequest } = await loadRequestModel();
        const withQuery = new HelpAskRequest({
            question: 'How do I check in?',
            currentRoute: '/flights/details?id=sample-flight'
        });
        expect(withQuery.currentRoute).to.equal('/flights/details');

        expect(() => new HelpAskRequest({
            question: 'How do I check in?',
            currentRoute: '/not-a-real-app-route'
        })).to.not.throw();
        const unknown = new HelpAskRequest({
            question: 'How do I check in?',
            currentRoute: '/not-a-real-app-route'
        });
        expect(unknown.question).to.equal('How do I check in?');
        expect([null, undefined, '', '/not-a-real-app-route']).to.include(unknown.currentRoute);
    });

    it('rejects currentRoute longer than 200 characters including the query string', async () => {
        const { HelpAskRequest } = await loadRequestModel();
        const longQuery = `?${'q'.repeat(201)}`;
        expect(() => new HelpAskRequest({
            question: 'How do I check in?',
            currentRoute: `/flights/details${longQuery}`
        })).to.throw(/currentRoute is too long/i);
    });
});
