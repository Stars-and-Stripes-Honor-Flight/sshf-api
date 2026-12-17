/**
 * POST /search/interpret result validation & sanitization contract (issue #174).
 *
 * models/search_interpret_result.js exports:
 * - MAX_EXPLANATION_LENGTH (300)
 * - buildSearchInterpretResult(rawOutput, options?)
 */
import { expect } from 'chai';
import { buildSearchCatalog } from '../models/search_catalog.js';
import { StructuredSearchRequest } from '../models/structured_search_request.js';

async function loadResultModel() {
    let mod;
    try {
        mod = await import('../models/search_interpret_result.js');
    } catch (error) {
        expect.fail(`models/search_interpret_result.js is not implemented (${error.message})`);
    }
    expect(mod.buildSearchInterpretResult, 'buildSearchInterpretResult').to.be.a('function');
    expect(mod.MAX_EXPLANATION_LENGTH, 'MAX_EXPLANATION_LENGTH').to.equal(300);
    return mod;
}

function assertStructuredAccepted(result) {
    expect(() => new StructuredSearchRequest(result.structured)).to.not.throw();
}

describe('SearchInterpretResult model', () => {
    const catalogVersion = buildSearchCatalog().version;

    it('accepts all five field types via typed Vertex slots and emits StructuredSearchRequest-compatible output', async () => {
        const { buildSearchInterpretResult } = await loadResultModel();
        const result = buildSearchInterpretResult({
            types: ['Veteran'],
            text: '',
            conditions: [
                { field: 'address.city', op: 'equals', stringValue: 'Racine' },
                { field: 'apparel.jacket_size', op: 'is_empty' },
                { field: 'medical.usesWheelchair', op: 'is', booleanValue: true },
                { field: 'birth_date', op: 'before', stringValue: '1950-01-01' },
                { field: 'metadata.created_at', op: 'between', rangeStart: '2024-01-01', rangeEnd: '2024-12-31' },
                { field: 'vet_type', op: 'is', stringValues: ['WWII', 'Korea'] },
                { field: 'flight.bus', op: 'is', stringValue: 'Alpha Green' }
            ],
            explanation: 'Veterans from Racine on Alpha4 needing a jacket.',
            unsupported: []
        });

        expect(result.catalogVersion).to.equal(catalogVersion);
        expect(result.dropped).to.deep.equal([]);
        expect(result.structured.types).to.deep.equal(['Veteran']);
        expect(result.structured.conditions).to.deep.equal([
            { field: 'address.city', op: 'equals', value: 'Racine' },
            { field: 'apparel.jacket_size', op: 'is_empty' },
            { field: 'medical.usesWheelchair', op: 'is', value: true },
            { field: 'birth_date', op: 'before', value: '1950-01-01' },
            { field: 'metadata.created_at', op: 'between', value: ['2024-01-01', '2024-12-31'] },
            { field: 'vet_type', op: 'is', value: ['WWII', 'Korea'] },
            { field: 'flight.bus', op: 'is', value: 'Alpha4' }
        ]);
        expect(result.explanation).to.include('Alpha Green');
        expect(result.explanation).to.not.include('Alpha4');
        assertStructuredAccepted(result);
    });

    it('supports numeric ranges and Medical Team guardian mapping', async () => {
        const { buildSearchInterpretResult } = await loadResultModel();
        const result = buildSearchInterpretResult({
            types: ['Guardian'],
            text: '',
            conditions: [
                { field: 'crew.crew_position', op: 'is', stringValue: 'Medical Team' },
                { field: 'flight.booksOrdered', op: 'between', rangeStart: '1', rangeEnd: '3' }
            ],
            explanation: 'Medical Team guardians with 1 to 3 books ordered.',
            unsupported: []
        });

        expect(result.dropped).to.deep.equal([]);
        expect(result.structured.conditions).to.deep.equal([
            { field: 'crew.crew_position', op: 'is', value: 'Medical Team' },
            { field: 'flight.booksOrdered', op: 'between', value: [1, 3] }
        ]);
        assertStructuredAccepted(result);
    });

    it('narrows record types for divergent enum values and drops conflicting cross-type conditions', async () => {
        const { buildSearchInterpretResult } = await loadResultModel();

        const narrowed = buildSearchInterpretResult({
            types: ['Veteran', 'Guardian'],
            text: '',
            conditions: [
                { field: 'medical.level', op: 'is', stringValue: 'A' }
            ],
            explanation: 'Guardians with medical level A.',
            unsupported: []
        });
        expect(narrowed.structured.types).to.deep.equal(['Guardian']);
        expect(narrowed.dropped).to.deep.equal([]);
        assertStructuredAccepted(narrowed);

        const conflicted = buildSearchInterpretResult({
            types: ['Veteran', 'Guardian'],
            text: '',
            conditions: [
                { field: 'vet_type', op: 'is', stringValue: 'Vietnam' },
                { field: 'crew.crew_position', op: 'is', stringValue: 'Medical Team' }
            ],
            explanation: 'Vietnam veterans on Medical Team.',
            unsupported: []
        });
        expect(conflicted.structured.conditions).to.have.length(1);
        expect(conflicted.dropped).to.have.length(1);
        expect(conflicted.dropped[0].clause).to.include('crew.crew_position');
        assertStructuredAccepted(conflicted);
    });

    it('drops unknown fields, Mango injection, invalid operators, bad enums, and invalid dates/ranges', async () => {
        const { buildSearchInterpretResult, MAX_EXPLANATION_LENGTH } = await loadResultModel();
        const result = buildSearchInterpretResult({
            types: ['Veteran', 'InvalidType'],
            text: 'Smith',
            conditions: [
                { field: '$where', op: 'equals', stringValue: '1==1' },
                { field: 'address.city', op: '$regex', stringValue: '.*' },
                { field: 'unknown.field', op: 'equals', stringValue: 'x' },
                { field: 'medical.limitations', op: 'wildcard', stringValue: '*cane*' },
                { field: 'vet_type', op: 'between', rangeStart: 'WWII', rangeEnd: 'Vietnam' },
                { field: 'vet_type', op: 'is', stringValue: 'Space Pirate' },
                { field: 'birth_date', op: 'before', stringValue: '2024-99-99' },
                { field: 'medical.usesWheelchair', op: 'is', stringValue: 'maybe' },
                { field: 'address.city', op: 'equals', stringValue: 'Racine' }
            ],
            explanation: `  ${'A'.repeat(MAX_EXPLANATION_LENGTH + 40)}  `,
            unsupported: [
                { clause: 'last summer', reason: 'No matching date field specified' }
            ]
        });

        expect(result.structured.types).to.deep.equal(['Veteran']);
        expect(result.structured.text).to.equal('Smith');
        expect(result.structured.conditions).to.deep.equal([
            { field: 'address.city', op: 'equals', value: 'Racine' }
        ]);
        expect(result.dropped.length).to.equal(9); // 8 invalid conditions + 1 model unsupported
        expect(result.explanation.length).to.be.at.most(MAX_EXPLANATION_LENGTH);
        assertStructuredAccepted(result);
    });

    it('drops inverted numeric/date ranges and scrubs SSNs from text, explanation, and dropped reasons', async () => {
        const { buildSearchInterpretResult } = await loadResultModel();
        const result = buildSearchInterpretResult({
            types: ['Guardian'],
            text: '123-45-6789',
            conditions: [
                { field: 'flight.booksOrdered', op: 'between', rangeStart: 5, rangeEnd: 1 },
                { field: 'crew.crew_position', op: 'is', stringValue: 'Medical Team' }
            ],
            explanation: 'Lookup for 123-45-6789 on Bravo2',
            unsupported: [
                { clause: 'ssn 123-45-6789', reason: 'Not supported' }
            ]
        });

        expect(result.structured.text).to.equal('');
        expect(result.explanation).to.not.include('123-45-6789');
        expect(result.explanation).to.include('Bravo White');
        expect(JSON.stringify(result.dropped)).to.not.include('123-45-6789');
        assertStructuredAccepted(result);
    });

    it('throws EMPTY_INTERPRETATION when nothing executable remains after dropping invalid clauses', async () => {
        const { buildSearchInterpretResult } = await loadResultModel();
        let caught;
        try {
            buildSearchInterpretResult({
                types: ['Veteran'],
                text: '',
                conditions: [
                    { field: 'bad.field', op: 'equals', stringValue: 'x' }
                ],
                explanation: 'Unsupported query.',
                unsupported: [{ clause: 'something', reason: 'Not searchable' }]
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).to.be.an('error');
        expect(caught.code).to.equal('EMPTY_INTERPRETATION');
        expect(caught.dropped).to.be.an('array').with.length(2);
    });

    it('throws INVALID_MODEL_OUTPUT when raw model output is not an object', async () => {
        const { buildSearchInterpretResult } = await loadResultModel();
        for (const bad of [null, undefined, 'string', [], 42]) {
            let caught;
            try {
                buildSearchInterpretResult(bad);
            } catch (error) {
                caught = error;
            }
            expect(caught, String(bad)).to.be.an('error');
            expect(caught.code).to.equal('INVALID_MODEL_OUTPUT');
        }
    });
});
