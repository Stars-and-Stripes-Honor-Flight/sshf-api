/**
 * SearchRequest paging, type, prefix, and phone path (issues #205 and #70).
 *
 * These tests fail until models/search_request.js grows offset, type,
 * lowercased lastnameKey, folded phone digits, and plan(). No production
 * code is added in this phase.
 *
 * This file does not edit test/search_request.test.js. That file still
 * expects wide "\ufff0" end keys, case-unchanged last-name keys, couch
 * limit equal to the page size, and all_by_phone_number2. Implementation
 * updates those cases in the ways the owner already approved, including the
 * revisions in the PR body (new name views for every name search, "*" type
 * slot, phone flight forced to All, 5-tuple phone keys).
 *
 * Pinned model contract:
 * - limit stays parsePageLimit(limit, 25, 100). "10abc" is 25, not 10.
 *   plan().couchLimit is the page size plus one, at most 101.
 * - offset is parsePageOffset (0-10000). It is not a couch skip by itself;
 *   plan().offset is what the route sends as skip when it is greater than 0.
 * - type is optional. Omitted and null mean no type filter. The only valid
 *   strings are Veteran and Guardian. Anything else, including "",
 *   "veteran", "*", surrounding spaces, and a repeated query array, throws
 *   "Validation failed: type must be Veteran or Guardian". No trimming.
 *   "*" is the view's any-type slot. It is not a request value.
 * - A provided phone_num is normalized before the length check: strip
 *   non-digits, then drop one leading 1 only when the result is exactly 11
 *   digits. Fewer than 3 digits after that throws the existing phone error.
 *   That phone error wins when type is also invalid. Omitted or "" phone_num
 *   is a name search.
 * - lastname is kept raw. lastnameKey is normalizeLastName / prefixRange.
 *   Hyphens stay. This replaces the case-unchanged strip.
 * - Status other than All forces flight to All on name and phone searches.
 * - plan() is the path selector. Every name plan reads one new view for
 *   the list and one count, with type slot Veteran, Guardian, or "*".
 *   Phone plans carry the all_by_scope_and_phone reads described in
 *   test/search_paging_contract.js.
 * - toJSON adds offset and type (null when unset). viewName is the name
 *   view for a name search and all_by_scope_and_phone for a phone search.
 *   plan().listView is that name view. plan().view is the phone view.
 *   The route builds the name-list query from plan() (couchLimit is the
 *   page size plus one, true prefix, listReduce false, skip when offset
 *   is greater than 0). SearchRequest does not expose getViewName or
 *   toQueryParams.
 */
import { expect } from 'chai';
import { PHONE_FETCH_LIMIT, SearchRequest } from '../models/search_request.js';
import { parsePageLimit, parsePageOffset } from '../models/page_limit.js';
import { prefixRange } from '../models/paged_response.js';
import { QueryRequest } from '../models/query_request.js';
import {
    PHONE_ERROR,
    PHONE_VIEW,
    TYPE_ERROR,
    namePlan,
    phonePlan
} from './search_paging_contract.js';

function request(data) {
    return new SearchRequest(data);
}

describe('SearchRequest paging and phone plan', () => {
    describe('defaults', () => {
        it('defaults offset to 0, type to null, and plans an Active name search', () => {
            const search = request();
            const plan = namePlan();

            expect(search.offset).to.equal(0);
            expect(search.type).to.equal(null);
            expect(search.limit).to.equal(25);
            expect(search.lastnameKey).to.equal('');
            expect(search.digitsOnlyPhone).to.equal('');
            expect(search.plan()).to.deep.equal(plan);
            expect(search.plan().listView).to.equal(plan.listView);
        });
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
                const search = request({ offset: input, status: 'All', flight: 'All' });
                expect(search.offset).to.equal(expected);
                expect(search.offset).to.equal(parsePageOffset(input));
                expect(search.plan().offset).to.equal(expected);
            });
        }
    });

    describe('limit', () => {
        const cases = [
            ['missing', undefined, 25],
            ['abc', 'abc', 25],
            ['partial 10abc', '10abc', 25],
            ['zero', 0, 25],
            ['negative', -3, 25],
            ['one', 1, 1],
            ['40', 40, 40],
            ['100', 100, 100],
            ['101', 101, 100],
            ['oversized', '10000000', 100],
            ['padded oversized', ' 10000000 ', 100],
            ['scientific', '1e7', 25],
            ['repeated', ['100', '10000000'], 25]
        ];

        for (const [label, input, pageSize] of cases) {
            it(`keeps strict page size ${pageSize} for limit ${label} and reads one extra row`, () => {
                const search = request({
                    limit: input,
                    status: 'All',
                    flight: 'All',
                    lastname: 'Sample'
                });
                const plan = search.plan();

                expect(search.limit).to.equal(pageSize);
                expect(search.limit).to.equal(parsePageLimit(input, 25, QueryRequest.MAX_LIMIT));
                expect(plan.limit).to.equal(pageSize);
                expect(plan.couchLimit).to.equal(pageSize + 1);
                expect(plan.couchLimit).to.be.at.most(101);
            });
        }
    });

    describe('type', () => {
        for (const type of ['Veteran', 'Guardian']) {
            it(`accepts type ${type} on a name search`, () => {
                const data = { status: 'All', flight: 'All', lastname: 'Sample', type };
                const search = request(data);

                expect(search.type).to.equal(type);
                expect(search.plan()).to.deep.equal(namePlan(data));
            });
        }

        for (const type of ['', 'veteran', 'guardian', ' Veteran', 'Guardian ', 'VeteranApp', 'Nope', '*', 1, true]) {
            it(`rejects type ${JSON.stringify(type)}`, () => {
                expect(() => request({ type, status: 'All', flight: 'All' })).to.throw(TYPE_ERROR);
            });
        }

        it('rejects a repeated type query', () => {
            expect(() => request({ type: ['Veteran', 'Guardian'], status: 'All', flight: 'All' }))
                .to.throw(TYPE_ERROR);
        });

        it('treats null type as omitted', () => {
            const data = { type: null, status: 'All', flight: 'All', lastname: 'Sample' };
            expect(request(data).plan()).to.deep.equal(namePlan(data));
        });

        it('reports the phone error when phone digits and type are both invalid', () => {
            expect(() => request({ phone_num: '12', type: 'Nope' })).to.throw(PHONE_ERROR);
        });
    });

    describe('lastname normalization', () => {
        const cases = [
            ['SMITH', 'smith'],
            ['smith', 'smith'],
            ['Sample', 'sample'],
            ["O'Brien", 'obrien'],
            ['St. John', 'stjohn'],
            ['Le Roy', 'leroy'],
            ['Sample-Ton', 'sample-ton'],
            ['Tab\tSample', 'tabsample'],
            [' . \'', ''],
            ['', '']
        ];

        for (const [lastname, lastnameKey] of cases) {
            it(`normalizes lastname ${JSON.stringify(lastname)} to ${JSON.stringify(lastnameKey)}`, () => {
                const data = { status: 'All', flight: 'All', lastname };
                const search = request(data);
                const range = prefixRange(lastname);

                expect(search.lastname).to.equal(lastname);
                expect(search.lastnameKey).to.equal(lastnameKey);
                expect(search.lastnameKey).to.equal(range.startkey);
                expect(search.plan()).to.deep.equal(namePlan(data));
            });
        }

        it('uses one lowercased prefix for SMITH and smith', () => {
            const upper = request({ status: 'Active', lastname: 'SMITH' }).plan();
            const lower = request({ status: 'Active', lastname: 'smith' }).plan();

            expect(upper.listView).to.equal('all_by_status_type_and_name');
            expect(upper.listStart).to.deep.equal(['Active', '*', 'smith']);
            expect(upper.listEnd).to.deep.equal(['Active', '*', 'smith\ufff0']);
            expect(lower.listStart).to.deep.equal(upper.listStart);
            expect(lower.listEnd).to.deep.equal(upper.listEnd);
            expect(upper.counts).to.deep.equal([{
                type: '*',
                start: ['Active', '*', 'smith'],
                end: ['Active', '*', 'smith\ufff0']
            }]);
        });
    });

    describe('name path selection', () => {
        const cases = [
            {
                label: 'default Active status',
                input: {}
            },
            {
                label: 'status and flight forces flight to All',
                input: { status: 'Flown', flight: 'SSHF-Nov2024', lastname: 'Sample' }
            },
            {
                label: 'flight only',
                input: { status: 'All', flight: 'SSHF-Nov2024', lastname: 'Sample' }
            },
            {
                label: 'all scope',
                input: { status: 'All', flight: 'All', lastname: 'Sample' }
            },
            {
                label: 'typed status',
                input: { status: 'Active', type: 'Veteran', lastname: "O'Sample" }
            },
            {
                label: 'typed flight',
                input: { status: 'All', flight: 'SSHF-Nov2024', type: 'Guardian', lastname: 'Sample' }
            },
            {
                label: 'typed all scope with offset',
                input: {
                    status: 'All',
                    flight: 'All',
                    type: 'Guardian',
                    lastname: 'Sample',
                    offset: 40,
                    limit: 10
                }
            }
        ];

        for (const { label, input } of cases) {
            it(`plans ${label}`, () => {
                const search = request(input);
                const plan = namePlan(input);

                expect(search.flight).to.equal(plan.flight);
                expect(search.plan()).to.deep.equal(plan);
                expect(search.plan().path).to.equal('name');
                expect(search.plan().listView).to.equal(plan.listView);
            });
        }

        it('plans the name list fields the route sends for a typed page', () => {
            const data = {
                status: 'All',
                flight: 'All',
                lastname: 'SMITH',
                offset: 15,
                limit: 40,
                type: 'Veteran'
            };
            const search = request(data);
            const plan = search.plan();

            expect(plan.path).to.equal('name');
            expect(plan.listView).to.equal('all_by_type_and_name');
            expect(plan.limit).to.equal(40);
            expect(plan.couchLimit).to.equal(41);
            expect(plan.offset).to.equal(15);
            expect(plan.listReduce).to.equal(false);
            expect(plan.listStart).to.deep.equal(['Veteran', 'smith']);
            expect(plan.listEnd).to.deep.equal(['Veteran', 'smith\ufff0']);
            expect(plan.countGroupLevel).to.equal(1);
        });

        it('plans offset 0 and listReduce false on an untyped first page', () => {
            const search = request({ status: 'Active', lastname: 'Sample', offset: 0 });
            const plan = search.plan();

            expect(plan.offset).to.equal(0);
            expect(plan.listReduce).to.equal(false);
            expect(plan.listEnd).to.deep.equal(['Active', '*', 'sample\ufff0']);
            expect(plan.listView).to.equal('all_by_status_type_and_name');
            expect(plan.counts).to.have.lengthOf(1);
            expect(plan.counts[0].type).to.equal('*');
        });
    });

    describe('phone normalization and path', () => {
        const cases = [
            ['(608) 555-0100', '6085550100'],
            ['1-414-555-1234', '4145551234'],
            ['14145551234', '4145551234'],
            ['+1 (414) 555-1234', '4145551234'],
            ['155-555-0100', '1555550100'],
            ['2-414-555-1234', '24145551234'],
            ['114145551234', '114145551234'],
            ['11111111111', '1111111111'],
            ['555-1212', '5551212'],
            ['112', '112'],
            ['1212', '1212']
        ];

        for (const [phone, digits] of cases) {
            it(`normalizes phone ${phone} to ${digits}`, () => {
                const data = { phone_num: phone, status: 'All', flight: 'All' };
                const search = request(data);

                expect(search.digitsOnlyPhone).to.equal(digits);
                expect(search.plan()).to.deep.equal(phonePlan(data));
                expect(search.plan().path).to.equal('phone');
                expect(search.plan().view).to.equal(PHONE_VIEW);
            });
        }

        for (const phone of ['1', '12', '5-5', 'abc', '   ', '1-1']) {
            it(`rejects phone ${JSON.stringify(phone)} with fewer than 3 digits`, () => {
                expect(() => request({ phone_num: phone })).to.throw(PHONE_ERROR);
            });
        }

        it('keeps a 3-digit number on the prefix path only', () => {
            const plan = request({ phone_num: '555', status: 'All', flight: 'All' }).plan();

            expect(plan.modes).to.deep.equal(['prefix']);
            expect(plan.reads).to.have.lengthOf(2);
            expect(plan.reads.every((read) => read.mode === 'prefix')).to.equal(true);
        });

        it('adds a last4 read only when the normalized input is exactly 4 digits', () => {
            const four = request({ phone_num: '1212', status: 'All', flight: 'All' }).plan();
            const five = request({ phone_num: '12121', status: 'All', flight: 'All' }).plan();

            expect(four.modes).to.deep.equal(['prefix', 'last4']);
            expect(four.reads.map((read) => read.mode)).to.deep.equal([
                'prefix', 'prefix', 'last4', 'last4'
            ]);
            expect(five.modes).to.deep.equal(['prefix']);
            expect(five.reads).to.have.lengthOf(2);
        });

        it('forces flight to All and uses the status scope when both are set', () => {
            const data = {
                phone_num: '608-555-0100',
                status: 'Active',
                flight: 'SSHF-Nov2024',
                lastname: 'Ignored'
            };
            const search = request(data);
            const plan = phonePlan(data);

            expect(search.flight).to.equal('All');
            expect(search.plan()).to.deep.equal(plan);
            expect(plan.scopeKind).to.equal('status');
            expect(plan.scopeValue).to.equal('Active');
            expect(plan.reads[0].start).to.deep.equal([
                'status',
                'Active',
                'Veteran',
                'prefix',
                '6085550100'
            ]);
            expect(JSON.stringify(plan.reads)).to.not.include('SSHF-Nov2024');
        });

        it('uses the Active status scope when status is omitted', () => {
            const plan = request({ phone_num: '6085550100' }).plan();

            expect(plan.scopeKind).to.equal('status');
            expect(plan.scopeValue).to.equal('Active');
            expect(plan.flight).to.equal('All');
            expect(plan.types).to.deep.equal(['Veteran', 'Guardian']);
        });

        it('uses one type and ignores lastname when type and phone are both set', () => {
            const data = {
                phone_num: '1-608-555-0100',
                status: 'All',
                flight: 'All',
                type: 'Guardian',
                lastname: 'Sample'
            };
            const plan = request(data).plan();

            expect(plan).to.deep.equal(phonePlan(data));
            expect(plan.digits).to.equal('6085550100');
            expect(plan.types).to.deep.equal(['Guardian']);
            expect(plan.reads).to.have.lengthOf(1);
            expect(JSON.stringify(plan.reads[0].start)).to.not.include('Sample');
            expect(JSON.stringify(plan.reads[0].start)).to.not.include('sample');
        });

        it('selects all, status, and flight scopes', () => {
            const all = request({
                phone_num: '6085550100',
                status: 'All',
                flight: 'All'
            }).plan();
            const status = request({
                phone_num: '6085550100',
                status: 'Flown',
                flight: 'All'
            }).plan();
            const flight = request({
                phone_num: '6085550100',
                status: 'All',
                flight: 'SSHF-Nov2024'
            }).plan();

            expect(all.scopeKind).to.equal('all');
            expect(all.reads[0].start.slice(0, 2)).to.deep.equal(['all', '']);
            expect(status.scopeKind).to.equal('status');
            expect(status.reads[0].start.slice(0, 2)).to.deep.equal(['status', 'Flown']);
            expect(flight.scopeKind).to.equal('flight');
            expect(flight.reads[0].start.slice(0, 2)).to.deep.equal(['flight', 'SSHF-Nov2024']);
            expect(PHONE_FETCH_LIMIT).to.equal(1000);
            expect(all.fetchLimit).to.equal(1000);
            expect(status.fetchLimit).to.equal(1000);
            expect(flight.fetchLimit).to.equal(1000);
        });
    });

    describe('toJSON', () => {
        it('includes offset and type on a name search', () => {
            const search = request({
                limit: 40,
                offset: 5,
                lastname: 'Le Roy',
                status: 'Active',
                type: 'Veteran'
            });

            expect(search.toJSON()).to.deep.equal({
                limit: 40,
                offset: 5,
                lastname: 'Le Roy',
                type: 'Veteran',
                status: 'Active',
                flight: 'All',
                phone_num: '',
                viewName: 'all_by_status_type_and_name'
            });
        });

        it('includes a null type and the phone view on a phone search', () => {
            const search = request({
                phone_num: '(608) 555-0100',
                status: 'All',
                flight: 'All'
            });

            expect(search.toJSON()).to.include({
                offset: 0,
                type: null,
                phone_num: '(608) 555-0100',
                viewName: PHONE_VIEW
            });
        });
    });
});
