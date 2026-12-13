/**
 * In-memory paging and last-name prefix helpers for GET /waitlist (issue #206).
 *
 * These tests fail until models/paged_response.js exports pageFromArray,
 * splitLimitPlusOne, normalizeLastName, lastNamePrefixMatch, and prefixRange.
 * No production behavior is implemented in this change.
 *
 * normalizeLastName strips only apostrophes, periods, and spaces, then
 * lowercases. Hyphens and other characters stay. prefixRange is the helper
 * contract; GET /waitlist still reads the full view and filters in Node.
 */
import { expect } from 'chai';

let pageFromArray;
let splitLimitPlusOne;
let normalizeLastName;
let lastNamePrefixMatch;
let prefixRange;

function unimplemented(name) {
    return () => {
        throw new Error(`${name} is not implemented`);
    };
}

before(async () => {
    try {
        const loaded = await import('../models/paged_response.js');
        pageFromArray = loaded.pageFromArray;
        splitLimitPlusOne = loaded.splitLimitPlusOne;
        normalizeLastName = loaded.normalizeLastName;
        lastNamePrefixMatch = loaded.lastNamePrefixMatch;
        prefixRange = loaded.prefixRange;
    } catch (error) {
        const code = error && (error.code || error.cause?.code);
        if (code !== 'ERR_MODULE_NOT_FOUND') {
            throw error;
        }
        pageFromArray = unimplemented('pageFromArray');
        splitLimitPlusOne = unimplemented('splitLimitPlusOne');
        normalizeLastName = unimplemented('normalizeLastName');
        lastNamePrefixMatch = unimplemented('lastNamePrefixMatch');
        prefixRange = unimplemented('prefixRange');
    }
});

describe('pageFromArray', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];

    it('returns an empty page for an empty list', () => {
        expect(pageFromArray([], 0, 20)).to.deep.equal({
            rows: [],
            total_rows: 0,
            offset: 0,
            has_more: false
        });
    });

    it('returns the last partial page with has_more false when the page ends on the last item', () => {
        expect(pageFromArray(items, 3, 2)).to.deep.equal({
            rows: ['d', 'e'],
            total_rows: 5,
            offset: 3,
            has_more: false
        });
    });

    it('returns a full last page with has_more false when offset + limit equals the length', () => {
        expect(pageFromArray(['a', 'b', 'c', 'd'], 2, 2)).to.deep.equal({
            rows: ['c', 'd'],
            total_rows: 4,
            offset: 2,
            has_more: false
        });
    });

    it('returns an empty page when offset is past the end and keeps that offset', () => {
        expect(pageFromArray(items, 10, 2)).to.deep.equal({
            rows: [],
            total_rows: 5,
            offset: 10,
            has_more: false
        });
    });

    it('sets has_more true when one more than limit items remain', () => {
        expect(pageFromArray(items, 0, 2)).to.deep.equal({
            rows: ['a', 'b'],
            total_rows: 5,
            offset: 0,
            has_more: true
        });
    });

    it('sets has_more false when the page size equals the whole list', () => {
        expect(pageFromArray(items, 0, 5)).to.deep.equal({
            rows: ['a', 'b', 'c', 'd', 'e'],
            total_rows: 5,
            offset: 0,
            has_more: false
        });
    });

    it('does not mutate the source array', () => {
        const source = ['a', 'b', 'c', 'd', 'e'];
        pageFromArray(source, 1, 2);
        expect(source).to.deep.equal(['a', 'b', 'c', 'd', 'e']);
    });
});

describe('splitLimitPlusOne', () => {
    it('drops the extra row and sets has_more when given limit + 1 rows', () => {
        const source = ['a', 'b', 'c'];
        expect(splitLimitPlusOne(source, 2)).to.deep.equal({
            rows: ['a', 'b'],
            has_more: true
        });
        expect(source).to.deep.equal(['a', 'b', 'c']);
    });

    it('keeps every row and sets has_more false when the count equals limit', () => {
        expect(splitLimitPlusOne(['a', 'b'], 2)).to.deep.equal({
            rows: ['a', 'b'],
            has_more: false
        });
    });

    it('keeps every row and sets has_more false when the count is below limit', () => {
        expect(splitLimitPlusOne(['a'], 2)).to.deep.equal({
            rows: ['a'],
            has_more: false
        });
    });

    it('returns an empty page when there are no rows', () => {
        expect(splitLimitPlusOne([], 2)).to.deep.equal({
            rows: [],
            has_more: false
        });
    });
});

describe('normalizeLastName', () => {
    it('strips apostrophes, periods, and spaces, then lowercases', () => {
        expect(normalizeLastName("O'Brien")).to.equal('obrien');
        expect(normalizeLastName('O. Brien')).to.equal('obrien');
        expect(normalizeLastName('O Brien')).to.equal('obrien');
        expect(normalizeLastName('OBrien')).to.equal('obrien');
        expect(normalizeLastName("  O'B. rien  ")).to.equal('obrien');
        expect(normalizeLastName("o'b")).to.equal('ob');
    });

    it('keeps characters other than apostrophe, period, and space', () => {
        expect(normalizeLastName('O-Brien')).to.equal('o-brien');
        expect(normalizeLastName('O,Brien')).to.equal('o,brien');
    });

    it('returns an empty string for an empty string', () => {
        expect(normalizeLastName('')).to.equal('');
    });
});

describe('lastNamePrefixMatch', () => {
    it('matches OBrien-style names from a punctuation-insensitive prefix', () => {
        expect(lastNamePrefixMatch('OBrien', "o'b")).to.equal(true);
        expect(lastNamePrefixMatch("O'Brien", 'OB')).to.equal(true);
        expect(lastNamePrefixMatch('O. Brien', 'o b')).to.equal(true);
        expect(lastNamePrefixMatch('O Brien', "O'B")).to.equal(true);
    });

    it('does not match a different name or a longer prefix', () => {
        expect(lastNamePrefixMatch('Oakq', "o'b")).to.equal(false);
        expect(lastNamePrefixMatch('OBrien', 'obrienz')).to.equal(false);
    });

    it('does not treat a hyphen as removable punctuation', () => {
        expect(lastNamePrefixMatch('O-Brien', "o'b")).to.equal(false);
        expect(lastNamePrefixMatch('O-Brien', 'o-br')).to.equal(true);
    });

    it('treats an empty prefix as a match and an empty last name as a match only for an empty prefix', () => {
        expect(lastNamePrefixMatch('Quillq', '')).to.equal(true);
        expect(lastNamePrefixMatch('', "o'b")).to.equal(false);
        expect(lastNamePrefixMatch('', '')).to.equal(true);
    });
});

describe('prefixRange', () => {
    it('builds a lowercase start key and an end key just past that prefix', () => {
        expect(prefixRange("o'b")).to.deep.equal({
            startkey: 'ob',
            endkey: 'ob\ufff0'
        });
        expect(prefixRange('O. Brien')).to.deep.equal({
            startkey: 'obrien',
            endkey: 'obrien\ufff0'
        });
    });

    it('uses an empty start key when the prefix normalizes to nothing', () => {
        expect(prefixRange(" ' . ")).to.deep.equal({
            startkey: '',
            endkey: '\ufff0'
        });
    });
});
