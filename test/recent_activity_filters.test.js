/**
 * RecentActivityRequest filters and plan() (issue #207).
 *
 * These tests fail until models/recent_activity_request.js accepts
 * lastname, recby, from, and to, and plan() selects path A or B.
 * No production code is added in this phase.
 *
 * Pinned model contract (test/recent_activity_paging_contract.js):
 * - type, offset, and limit stay on the shared parsers. Default limit is
 *   20. Limit clamps to 1-100. Offset clamps to 0-10000. Existing
 *   test/recent_activity_request.test.js still owns the unfiltered cases,
 *   including toJSON()'s four fields.
 * - lastname is kept as given. lastnameKey is normalizeLastName
 *   (apostrophes, periods, and whitespace removed, then lowercase;
 *   hyphens stay). An empty key is no filter.
 * - recby is trimmed and lowercased. Empty is no filter.
 * - from and to accept YYYY-MM-DD or YYYY-MM-DDThh:mm:ss[.sss]Z, after
 *   trim. Anything else, including 2026-02-31, is invalid. from later than
 *   to is invalid. Blank is no filter. validate() reports type first, then
 *   from, then to, then the range. The route turns that into 400.
 * - plan() is {path, view, startkey, endkey, offset, limit, filters}.
 *   Path A has null keys. A date-only "to" startkey ends in "\ufff0".
 */
import { expect } from 'chai';
import { RecentActivityRequest } from '../models/recent_activity_request.js';
import { normalizeLastName } from '../models/paged_response.js';
import { parsePageLimit, parsePageOffset } from '../models/page_limit.js';
import {
    ACTIVITY_DEFAULT_LIMIT,
    ACTIVITY_VIEWS,
    FROM_ERROR,
    RANGE_ERROR,
    TO_ERROR,
    activityPlan
} from './recent_activity_paging_contract.js';

function request(data) {
    return new RecentActivityRequest(data);
}

describe('RecentActivityRequest filters', () => {
    describe('defaults and path A', () => {
        it('keeps limit 20, offset 0, and no filters, and plans path A', () => {
            const activity = request({ type: 'modified' });

            expect(activity.limit).to.equal(ACTIVITY_DEFAULT_LIMIT);
            expect(activity.offset).to.equal(0);
            expect(activity.lastname).to.equal('');
            expect(activity.lastnameKey).to.equal('');
            expect(activity.recby).to.equal('');
            expect(activity.from).to.equal('');
            expect(activity.to).to.equal('');
            expect(activity.validate()).to.deep.equal({ valid: true });
            expect(activity).to.respondTo('plan');
            expect(activity.plan()).to.deep.equal(activityPlan({ type: 'modified' }));
            expect(activity.plan().path).to.equal('A');
            expect(activity.plan().view).to.equal('admin_recent_changes');
            expect(activity.plan().startkey).to.equal(null);
            expect(activity.plan().endkey).to.equal(null);
            expect(activity.getViewName()).to.equal(activity.plan().view);
        });

        it('treats blank lastname, recby, from, and to as no filter', () => {
            const activity = request({
                type: 'added',
                lastname: "'.  ",
                recby: '   ',
                from: '  ',
                to: ''
            });

            expect(activity.lastname).to.equal("'.  ");
            expect(activity.lastnameKey).to.equal('');
            expect(activity.recby).to.equal('');
            expect(activity.from).to.equal('');
            expect(activity.to).to.equal('');
            expect(activity.validate()).to.deep.equal({ valid: true });
            expect(activity.plan()).to.deep.equal(activityPlan({
                type: 'added',
                lastname: "'.  ",
                recby: '   ',
                from: '  ',
                to: ''
            }));
            expect(activity.plan().path).to.equal('A');
            expect(activity.plan().view).to.equal('admin_recent_additions');
        });

        it('keeps the unfiltered query string on path A', () => {
            const activity = request({ type: 'call', offset: 10, limit: 25 });

            expect(activity.toQueryParams()).to.equal('skip=10&limit=25&descending=true');
            expect(activity.plan().path).to.equal('A');
            expect(activity.plan().offset).to.equal(10);
            expect(activity.plan().limit).to.equal(25);
        });
    });

    describe('type, offset, and limit', () => {
        it('still rejects a missing or unknown type before date errors', () => {
            expect(request().validate()).to.deep.equal({
                valid: false,
                error: 'type parameter is required'
            });
            expect(request({ from: 'nope' }).validate()).to.deep.equal({
                valid: false,
                error: 'type parameter is required'
            });
            expect(request({ type: 'invalid', from: '2026-02-31' }).validate()).to.deep.equal({
                valid: false,
                error: 'type must be one of: modified, added, call, flight, pairing'
            });
        });

        it('keeps the shared 1-100 limit and 0-10000 offset when a filter is set', () => {
            const activity = request({
                type: 'flight',
                limit: '102',
                offset: '10001',
                lastname: 'sam'
            });

            expect(activity.limit).to.equal(100);
            expect(activity.limit).to.equal(parsePageLimit('102', ACTIVITY_DEFAULT_LIMIT));
            expect(activity.offset).to.equal(10000);
            expect(activity.offset).to.equal(parsePageOffset('10001'));
            expect(activity.plan().limit).to.equal(100);
            expect(activity.plan().offset).to.equal(10000);
            expect(activity.plan().path).to.equal('B');
            expect(activity.plan().view).to.equal(ACTIVITY_VIEWS.flight);
        });

        it('still uses default limit 20 for an empty or zero limit', () => {
            const activity = request({ type: 'pairing', limit: 0, recby: 'quinn' });

            expect(activity.limit).to.equal(20);
            expect(activity.plan().limit).to.equal(20);
            expect(activity.plan().view).to.equal(ACTIVITY_VIEWS.pairing);
        });
    });

    describe('lastname', () => {
        const cases = [
            ["O'Brien", 'obrien'],
            ['st. john', 'stjohn'],
            ['  Anne-Marie  ', 'anne-marie'],
            ['SAMPLETON', 'sampleton']
        ];

        for (const [lastname, lastnameKey] of cases) {
            it(`keeps ${JSON.stringify(lastname)} and normalizes the key to ${lastnameKey}`, () => {
                const activity = request({ type: 'modified', lastname });

                expect(activity.lastname).to.equal(lastname);
                expect(activity.lastnameKey).to.equal(lastnameKey);
                expect(activity.lastnameKey).to.equal(normalizeLastName(lastname));
                expect(activity.plan().path).to.equal('B');
                expect(activity.plan().filters.lastnameKey).to.equal(lastnameKey);
                expect(activity.plan().startkey).to.equal(null);
                expect(activity.plan().endkey).to.equal(null);
            });
        }
    });

    describe('recby', () => {
        it('trims and lowercases recby', () => {
            const activity = request({ type: 'call', recby: '  Quinn Editor  ' });

            expect(activity.recby).to.equal('quinn editor');
            expect(activity.plan()).to.deep.equal(activityPlan({
                type: 'call',
                recby: '  Quinn Editor  '
            }));
            expect(activity.plan().path).to.equal('B');
            expect(activity.plan().filters.recby).to.equal('quinn editor');
        });
    });

    describe('from and to', () => {
        const valid = [
            ['date only', { from: '2026-12-01', to: '2026-12-13' }],
            ['trimmed date', { from: '  2026-12-01  ', to: ' 2026-12-13 ' }],
            ['timestamps', { from: '2026-12-01T00:00:00Z', to: '2026-12-13T14:05:09Z' }],
            ['fractional seconds', { from: '2026-12-01T00:00:00.1Z', to: '2026-12-13T14:05:09.123Z' }],
            ['two-digit fraction', { from: '2026-12-13T00:00:00.12Z', to: '2026-12-13T00:00:00.12Z' }],
            ['same calendar day', { from: '2026-12-13', to: '2026-12-13' }],
            ['leap day', { from: '2024-02-29', to: '2024-02-29T23:59:59Z' }],
            ['from at the to instant', { from: '2026-12-13T00:00:00.000Z', to: '2026-12-13T00:00:00Z' }],
            ['timestamp inside a date-only to', { from: '2026-12-13T23:59:59.999Z', to: '2026-12-13' }],
            ['date-only from equal to midnight of that day', { from: '2026-12-13', to: '2026-12-13T00:00:00Z' }],
            ['from only', { from: '2026-06-01T08:09:10Z' }],
            ['to only', { to: '2026-06-01' }]
        ];

        for (const [label, query] of valid) {
            it(`accepts ${label}`, () => {
                const activity = request({ type: 'modified', ...query });

                expect(activity.validate()).to.deep.equal({ valid: true });
                expect(activity.from).to.equal(query.from ? String(query.from).trim() : '');
                expect(activity.to).to.equal(query.to ? String(query.to).trim() : '');
                expect(activity.plan()).to.deep.equal(activityPlan({ type: 'modified', ...query }));
            });
        }

        const invalidFrom = [
            'nope',
            '2026-02-31',
            '2026-02-29',
            '2026-13-01',
            '2026-00-10',
            '2026-12-00',
            '2026-12-13T24:00:00Z',
            '2026-12-13T14:60:00Z',
            '2026-12-13T14:05:60Z',
            '2026-12-13T14:05:09',
            '2026-12-13T14:05:09z',
            '2026-12-13t14:05:09Z',
            '2026-12-13T14:05:09+00:00',
            '2026-12-13T14:05:09.1234Z',
            '2026-12-13T14:05:09.Z',
            '2026/12/13',
            '2026-2-3'
        ];

        for (const from of invalidFrom) {
            it(`rejects from ${JSON.stringify(from)}`, () => {
                const activity = request({ type: 'added', from, to: '2026-12-31' });

                expect(activity.validate()).to.deep.equal({ valid: false, error: FROM_ERROR });
            });
        }

        for (const to of ['garbage', '2026-04-31', '2026-12-13T25:00:00Z']) {
            it(`rejects to ${JSON.stringify(to)}`, () => {
                const activity = request({ type: 'added', from: '2026-01-01', to });

                expect(activity.validate()).to.deep.equal({ valid: false, error: TO_ERROR });
            });
        }

        it('reports from before to when both are invalid', () => {
            const activity = request({ type: 'modified', from: 'nope', to: 'also-nope' });

            expect(activity.validate()).to.deep.equal({ valid: false, error: FROM_ERROR });
        });

        const ranges = [
            { from: '2026-12-14', to: '2026-12-13' },
            { from: '2026-12-13T15:00:00Z', to: '2026-12-13T14:00:00Z' },
            { from: '2026-12-14T00:00:00Z', to: '2026-12-13' },
            { from: '2026-12-13T00:00:00.001Z', to: '2026-12-13T00:00:00.000Z' }
        ];

        for (const query of ranges) {
            it(`rejects from ${query.from} later than to ${query.to}`, () => {
                const activity = request({ type: 'flight', ...query });

                expect(activity.validate()).to.deep.equal({ valid: false, error: RANGE_ERROR });
            });
        }
    });

    describe('plan keys', () => {
        it('uses a date-only to as the descending startkey ending in \\ufff0', () => {
            const activity = request({
                type: 'pairing',
                from: '2026-12-01',
                to: '2026-12-13'
            });
            const plan = activity.plan();

            expect(plan).to.deep.equal(activityPlan({
                type: 'pairing',
                from: '2026-12-01',
                to: '2026-12-13'
            }));
            expect(plan.path).to.equal('B');
            expect(plan.view).to.equal('admin_recent_pairing_changes');
            expect(plan.startkey).to.equal('2026-12-13\ufff0');
            expect(plan.endkey).to.equal('2026-12-01');
            expect(plan.filters.from).to.deep.equal({ kind: 'date', value: '2026-12-01' });
            expect(plan.filters.to).to.deep.equal({ kind: 'date', value: '2026-12-13' });
        });

        it('uses timestamp strings unchanged and leaves the open end null', () => {
            const toOnly = request({ type: 'modified', to: '2026-12-13T14:05:09.123Z' });
            const fromOnly = request({ type: 'modified', from: '2026-12-01T00:00:00.5Z' });

            expect(toOnly.plan().startkey).to.equal('2026-12-13T14:05:09.123Z');
            expect(toOnly.plan().endkey).to.equal(null);
            expect(toOnly.plan().filters.to).to.deep.equal({
                kind: 'timestamp',
                value: '2026-12-13T14:05:09.123Z'
            });
            expect(fromOnly.plan().startkey).to.equal(null);
            expect(fromOnly.plan().endkey).to.equal('2026-12-01T00:00:00.5Z');
            expect(fromOnly.plan().filters.from.kind).to.equal('timestamp');
        });

        it('plans path B for each activity type', () => {
            for (const [type, view] of Object.entries(ACTIVITY_VIEWS)) {
                const plan = request({ type, recby: 'quinn' }).plan();
                expect(plan.path).to.equal('B');
                expect(plan.view).to.equal(view);
            }
        });

        it('combines lastname, recby, and both dates on one plan', () => {
            const query = {
                type: 'call',
                lastname: "O'Brien",
                recby: ' Ada ',
                from: '2026-01-01',
                to: '2026-06-15T12:00:00Z',
                offset: 40,
                limit: 5
            };
            const activity = request(query);

            expect(activity.plan()).to.deep.equal(activityPlan(query));
            expect(activity.plan().path).to.equal('B');
            expect(activity.plan().filters.lastnameKey).to.equal('obrien');
            expect(activity.plan().filters.recby).to.equal('ada');
            expect(activity.plan().startkey).to.equal('2026-06-15T12:00:00Z');
            expect(activity.plan().endkey).to.equal('2026-01-01');
            expect(activity.plan().offset).to.equal(40);
            expect(activity.plan().limit).to.equal(5);
        });
    });
});
