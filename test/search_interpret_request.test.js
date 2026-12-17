/**
 * POST /search/interpret request model contract (issue #174).
 *
 * models/search_interpret_request.js exports:
 * - MAX_QUESTION_LENGTH (500)
 * - MAX_FLIGHT_CONTEXT (50)
 * - SearchInterpretRequest
 */
import { expect } from 'chai';

async function loadRequestModel() {
    let mod;
    try {
        mod = await import('../models/search_interpret_request.js');
    } catch (error) {
        expect.fail(`models/search_interpret_request.js is not implemented (${error.message})`);
    }
    expect(mod.SearchInterpretRequest, 'SearchInterpretRequest').to.be.a('function');
    expect(mod.MAX_QUESTION_LENGTH, 'MAX_QUESTION_LENGTH').to.equal(500);
    expect(mod.MAX_FLIGHT_CONTEXT, 'MAX_FLIGHT_CONTEXT').to.equal(50);
    return mod;
}

describe('SearchInterpretRequest model', () => {
    it('trims question and defaults flights to an empty array', async () => {
        const { SearchInterpretRequest } = await loadRequestModel();
        const req = new SearchInterpretRequest({
            question: '  veterans from Racine who need a jacket  '
        });
        expect(req.question).to.equal('veterans from Racine who need a jacket');
        expect(req.flights).to.deep.equal([]);
    });

    it('accepts up to 50 flight context items and strips unexpected keys', async () => {
        const { SearchInterpretRequest } = await loadRequestModel();
        const req = new SearchInterpretRequest({
            question: 'veterans on the November flight',
            flights: [
                {
                    name: '  F23  ',
                    flight_date: ' 2026-11-04 ',
                    _id: 'ignored-id',
                    stops: { alpha: ['Memorial'] },
                    notes: 'private note'
                }
            ]
        });
        expect(req.flights).to.deep.equal([
            { name: 'F23', flight_date: '2026-11-04' }
        ]);
    });

    it('rejects non-object bodies and unknown top-level keys', async () => {
        const { SearchInterpretRequest } = await loadRequestModel();
        for (const bad of [null, 'text', ['question'], 42]) {
            expect(() => new SearchInterpretRequest(bad)).to.throw(/Validation failed:/);
        }
        expect(() => new SearchInterpretRequest({
            question: 'veterans',
            extra: true
        })).to.throw(/Validation failed:.*unknown/i);
    });

    it('rejects missing, blank, non-string, overlong, and control-char questions', async () => {
        const { SearchInterpretRequest } = await loadRequestModel();
        for (const question of [undefined, null, 123, '', '   ', 'x'.repeat(501), 'bad\u0007question']) {
            expect(() => new SearchInterpretRequest({ question }), String(question)).to.throw(/Validation failed:/);
        }
        const maxOk = new SearchInterpretRequest({ question: 'x'.repeat(500) });
        expect(maxOk.question).to.have.length(500);
    });

    it('rejects SSNs in question or flights without echoing the SSN', async () => {
        const { SearchInterpretRequest } = await loadRequestModel();
        const samples = [
            { question: 'veteran ssn 123-45-6789' },
            { question: 'social security 123456789' },
            { question: 'flight check', flights: [{ name: '123-45-6789', flight_date: '2026-11-04' }] }
        ];
        for (const payload of samples) {
            let caught;
            try {
                new SearchInterpretRequest(payload);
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

    it('validates flights array shape, size cap, and item fields', async () => {
        const { SearchInterpretRequest, MAX_FLIGHT_CONTEXT } = await loadRequestModel();
        expect(() => new SearchInterpretRequest({
            question: 'veterans',
            flights: 'not-an-array'
        })).to.throw(/Validation failed:/);

        const tooMany = Array.from({ length: MAX_FLIGHT_CONTEXT + 1 }, (_, i) => ({
            name: `F${i + 1}`,
            flight_date: '2026-11-04'
        }));
        expect(() => new SearchInterpretRequest({
            question: 'veterans',
            flights: tooMany
        })).to.throw(/Validation failed:/);

        for (const badItem of [null, 'F23', ['F23'], {}, { name: '' }, { name: 'F23\u0000' }, { name: 'F'.repeat(101) }]) {
            expect(() => new SearchInterpretRequest({
                question: 'veterans',
                flights: [badItem]
            }), JSON.stringify(badItem)).to.throw(/Validation failed:/);
        }

        expect(() => new SearchInterpretRequest({
            question: 'veterans',
            flights: [{ name: 'F23', flight_date: '2026-11-04\n' }]
        })).to.throw(/Validation failed:/);
    });
});
