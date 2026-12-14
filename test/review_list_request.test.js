/**
 * ReviewListRequest (issue #208). Mirrors WaitlistRequest.
 *
 * These tests fail until models/review_list_request.js exports ReviewListRequest.
 * No production behavior is implemented in this change.
 *
 * Pinned contract:
 * - status defaults to New when omitted. '' , 'new', ' New', and unknown values
 *   are invalid. Error string is "Invalid application status".
 * - type is optional. Omitted type is null. '' , whitespace, and any value other
 *   than VeteranApp or GuardianApp is invalid. Error string is
 *   "Application type must be VeteranApp or GuardianApp". No trimming.
 * - When status and type are both invalid, the status error wins.
 * - limit uses today's lenient parseInt (not parsePageLimit): partial numbers
 *   such as "10abc" parse, non-numeric values default to 25, values below 1
 *   become 1, values above 500 become 500. A one-element array uses parseInt.
 *   plan().limit is that page size. The route, not the model, adds one when
 *   it queries CouchDB.
 * - offset uses parsePageOffset: 0-10000, non-integers and arrays become 0,
 *   values above 10000 become 10000. "10abc" is 0, unlike limit.
 * - lastname keeps the raw text. lastnameKey is normalizeLastName. A key that
 *   is empty after normalization is no last-name filter. Hyphens stay.
 * - plan() returns null when validate() is not valid.
 * - plan() paths:
 *     status       new_apps                 no type and no lastnameKey
 *     status-type  apps_by_status_type      type set and no lastnameKey
 *     lastname     apps_by_status_last_name any non-empty lastnameKey,
 *                  including when type is also set
 */
import { expect } from 'chai';

const STATUS_ERROR = 'Invalid application status';
const TYPE_ERROR = 'Application type must be VeteranApp or GuardianApp';
const STATUSES = ['New', 'Hold', 'Accepted', 'Rejected', 'Trash'];

let ReviewListRequest;

function unimplemented() {
    throw new Error('ReviewListRequest is not implemented');
}

before(async () => {
    try {
        const loaded = await import('../models/review_list_request.js');
        ReviewListRequest = loaded.ReviewListRequest;
        if (typeof ReviewListRequest !== 'function') {
            ReviewListRequest = unimplemented;
        }
    } catch (error) {
        const code = error && (error.code || error.cause?.code);
        if (code !== 'ERR_MODULE_NOT_FOUND') {
            throw error;
        }
        ReviewListRequest = unimplemented;
    }
});

function planOf(data) {
    return new ReviewListRequest(data).plan();
}

describe('ReviewListRequest', () => {
    describe('defaults', () => {
        it('defaults status to New, type to null, offset to 0, and limit to 25', () => {
            const request = new ReviewListRequest();

            expect(request.status).to.equal('New');
            expect(request.type).to.equal(null);
            expect(request.offset).to.equal(0);
            expect(request.limit).to.equal(25);
            expect(request.lastname).to.equal('');
            expect(request.lastnameKey).to.equal('');
            expect(request.validate()).to.deep.equal({ valid: true });
            expect(planOf()).to.deep.equal({
                path: 'status',
                view: 'new_apps',
                status: 'New',
                type: null,
                lastnameKey: '',
                offset: 0,
                limit: 25
            });
        });
    });

    describe('status', () => {
        for (const status of STATUSES) {
            it(`accepts status ${status} and chooses the status path`, () => {
                const request = new ReviewListRequest({ status });

                expect(request.validate()).to.deep.equal({ valid: true });
                expect(request.plan()).to.deep.equal({
                    path: 'status',
                    view: 'new_apps',
                    status,
                    type: null,
                    lastnameKey: '',
                    offset: 0,
                    limit: 25
                });
            });
        }

        for (const status of ['', 'new', 'NEW', ' New', 'Bogus', 'Active']) {
            it(`rejects status ${JSON.stringify(status)}`, () => {
                const request = new ReviewListRequest({ status });
                const result = request.validate();

                expect(result.valid).to.equal(false);
                expect(result.error).to.equal(STATUS_ERROR);
                expect(request.plan()).to.equal(null);
            });
        }
    });

    describe('type', () => {
        for (const type of ['VeteranApp', 'GuardianApp']) {
            it(`accepts type ${type} and chooses the status-type path`, () => {
                const request = new ReviewListRequest({ status: 'Hold', type });

                expect(request.type).to.equal(type);
                expect(request.validate()).to.deep.equal({ valid: true });
                expect(request.plan()).to.deep.equal({
                    path: 'status-type',
                    view: 'apps_by_status_type',
                    status: 'Hold',
                    type,
                    lastnameKey: '',
                    offset: 0,
                    limit: 25
                });
            });
        }

        for (const type of ['', 'Veteran', 'veteranapp', ' GuardianApp', 'Nope']) {
            it(`rejects type ${JSON.stringify(type)}`, () => {
                const request = new ReviewListRequest({ type });
                const result = request.validate();

                expect(result.valid).to.equal(false);
                expect(result.error).to.equal(TYPE_ERROR);
                expect(request.plan()).to.equal(null);
            });
        }

        it('reports the status error when status and type are both invalid', () => {
            const result = new ReviewListRequest({ status: 'Bogus', type: 'Nope' }).validate();

            expect(result.valid).to.equal(false);
            expect(result.error).to.equal(STATUS_ERROR);
        });
    });

    describe('limit', () => {
        const cases = [
            ['missing', undefined, 25],
            ['empty string', '', 25],
            ['abc', 'abc', 25],
            ['null', null, 25],
            ['true', true, 25],
            ['partial 10abc', '10abc', 25],
            ['zero', 0, 25],
            ['negative', -3, 25],
            ['string zero', '0', 25],
            ['one', 1, 1],
            ['500', 500, 100],
            ['501', 501, 100],
            ['9999', '9999', 100],
            ['padded 40', ' 40', 40],
            ['float 25.9', 25.9, 25],
            ['string float 25.9', '25.9', 25],
            ['one-element array', ['40'], 25]
        ];

        for (const [label, input, expected] of cases) {
            it(`parses limit ${label} as page size ${expected}`, () => {
                expect(new ReviewListRequest({ limit: input }).limit).to.equal(expected);
            });
        }
    });

    describe('offset', () => {
        const cases = [
            ['missing', undefined, 0],
            ['empty string', '', 0],
            ['abc', 'abc', 0],
            ['partial 10abc', '10abc', 0],
            ['negative', -4, 0],
            ['float', 1.5, 0],
            ['true', true, 0],
            ['one-element array', ['5'], 0],
            ['zero', 0, 0],
            ['string zero', '0', 0],
            ['padded 12', ' 12 ', 12],
            ['10000', 10000, 10000],
            ['10001', '10001', 10000]
        ];

        for (const [label, input, expected] of cases) {
            it(`parses offset ${label} as ${expected}`, () => {
                const request = new ReviewListRequest({ offset: input, limit: 10 });

                expect(request.offset).to.equal(expected);
                expect(request.validate().valid).to.equal(true);
                expect(request.plan().offset).to.equal(expected);
                expect(request.plan().limit).to.equal(10);
            });
        }
    });

    describe('lastname', () => {
        it('keeps the raw lastname and stores a normalized lastnameKey', () => {
            const request = new ReviewListRequest({ lastname: "  O'Sample. Ton  " });

            expect(request.lastname).to.equal("  O'Sample. Ton  ");
            expect(request.lastnameKey).to.equal('osampleton');
            expect(request.plan()).to.deep.equal({
                path: 'lastname',
                view: 'apps_by_status_last_name',
                status: 'New',
                type: null,
                lastnameKey: 'osampleton',
                offset: 0,
                limit: 25
            });
        });

        it('normalizes an o\'b prefix by stripping punctuation and lowercasing', () => {
            expect(new ReviewListRequest({ lastname: "o'b" }).lastnameKey).to.equal('ob');
            expect(new ReviewListRequest({ lastname: 'O. Sample' }).lastnameKey).to.equal('osample');
            expect(new ReviewListRequest({ lastname: 'O Sample' }).lastnameKey).to.equal('osample');
        });

        it('keeps hyphens while normalizing lastname', () => {
            const request = new ReviewListRequest({ lastname: 'O-Sample', status: 'Trash' });

            expect(request.lastnameKey).to.equal('o-sample');
            expect(request.plan().path).to.equal('lastname');
            expect(request.plan().view).to.equal('apps_by_status_last_name');
            expect(request.plan().status).to.equal('Trash');
        });

        for (const lastname of ['', '   ', " . '", ".' "]) {
            it(`treats lastname ${JSON.stringify(lastname)} as no last-name filter`, () => {
                const request = new ReviewListRequest({ lastname });

                expect(request.lastnameKey).to.equal('');
                expect(request.validate().valid).to.equal(true);
                expect(request.plan().path).to.equal('status');
                expect(request.plan().view).to.equal('new_apps');
            });
        }

        it('chooses the lastname path when type is also set', () => {
            const request = new ReviewListRequest({
                status: 'Rejected',
                type: 'GuardianApp',
                lastname: "o'b",
                offset: 3,
                limit: 5
            });

            expect(request.validate()).to.deep.equal({ valid: true });
            expect(request.plan()).to.deep.equal({
                path: 'lastname',
                view: 'apps_by_status_last_name',
                status: 'Rejected',
                type: 'GuardianApp',
                lastnameKey: 'ob',
                offset: 3,
                limit: 5
            });
        });

        it('keeps the status-type path when lastname normalizes to empty', () => {
            const request = new ReviewListRequest({
                status: 'Accepted',
                type: 'VeteranApp',
                lastname: '   '
            });

            expect(request.plan()).to.deep.equal({
                path: 'status-type',
                view: 'apps_by_status_type',
                status: 'Accepted',
                type: 'VeteranApp',
                lastnameKey: '',
                offset: 0,
                limit: 25
            });
        });
    });
});
