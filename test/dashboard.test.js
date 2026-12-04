/**
 * Home page dashboard contract.
 *
 * models/dashboard.js exports foldWaitlistCounts(rows),
 * oldestApplicationDate(keys), summarizeFlight(flight, rows),
 * DASHBOARD_CACHE_TTL_MS, and clearDashboardCache().
 * routes/dashboard.js exports getDashboard(req, res).
 * Neither module fetches. getDashboard reads DB_URL and DB_NAME per request.
 * req.dashboardNow(), when it is a function, is the clock in epoch ms.
 *
 * The modules are not implemented yet. These tests fail until they are.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { VET_TYPES } from '../models/veteran.js';

const modelModule = await loadOptional('../models/dashboard.js', 'models/dashboard.js is not implemented');
const routeModule = await loadOptional('../routes/dashboard.js', 'routes/dashboard.js is not implemented');

const FLIGHT_PAST = 'flight-past';
const FLIGHT_NEXT = 'flight-next';
const PAST_NAME = 'SSHF-Test-2020';
const NEXT_NAME = 'SSHF-Test-2026';
const PERSON_TOKEN = 'Hiddenvet';
const PERSON_ID = 'person-hidden-1';

async function loadOptional(specifier, message) {
    try {
        return await import(specifier);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            return { error: new Error(message) };
        }
        throw error;
    }
}

function model() {
    if (modelModule.error) {
        throw modelModule.error;
    }
    for (const name of [
        'foldWaitlistCounts',
        'oldestApplicationDate',
        'summarizeFlight',
        'clearDashboardCache'
    ]) {
        if (typeof modelModule[name] !== 'function') {
            throw new Error(`models/dashboard.js must export ${name}`);
        }
    }
    if (modelModule.DASHBOARD_CACHE_TTL_MS !== 60000) {
        throw new Error('models/dashboard.js must export DASHBOARD_CACHE_TTL_MS as 60000');
    }
    return modelModule;
}

function handler() {
    model();
    if (routeModule.error) {
        throw routeModule.error;
    }
    if (typeof routeModule.getDashboard !== 'function') {
        throw new Error('routes/dashboard.js must export getDashboard');
    }
    return routeModule.getDashboard;
}

function zeroTypes() {
    return Object.fromEntries(VET_TYPES.map((type) => [type, 0]));
}

function countRow(bucket, status, value) {
    return { key: [bucket, status], value };
}

function flightDoc(fields) {
    return {
        _id: fields.id,
        _rev: '1-test',
        type: 'Flight',
        name: fields.name,
        flight_date: fields.flightDate,
        capacity: fields.capacity ?? 40,
        completed: Object.prototype.hasOwnProperty.call(fields, 'completed') ? fields.completed : false
    };
}

function pairingRow(fields) {
    const seat = Object.prototype.hasOwnProperty.call(fields, 'seat') ? fields.seat : '';
    const doc = {
        _id: fields.id,
        type: fields.type,
        name: { first: PERSON_TOKEN, last: 'Example' },
        flight: {
            id: fields.flightName,
            status: fields.status || 'Active',
            seat,
            nofly: fields.nofly === true,
            training_complete: Object.prototype.hasOwnProperty.call(fields, 'trainingRaw')
                ? fields.trainingRaw
                : fields.trainingComplete === true,
            confirmed_date: fields.confirmed ? '2026-01-02' : ''
        },
        mail_call: {
            received: Object.prototype.hasOwnProperty.call(fields, 'mailRaw')
                ? fields.mailRaw
                : fields.mailReceived === true
        }
    };
    if (fields.type === 'Guardian') {
        doc.crew = {
            crew_position: fields.crewPosition || '',
            comms_username: fields.crewPosition ? 'crew-user' : ''
        };
    }
    return {
        id: fields.id,
        key: [fields.flightName, fields.id, fields.type === 'Guardian' ? 1 : 0],
        value: {
            type: fields.type,
            id: fields.id,
            name_first: PERSON_TOKEN,
            name_last: 'Example',
            bus: 'Alpha1',
            seat,
            nofly: fields.nofly ? 'nofly' : '',
            confirmed: fields.confirmed ? '' : 'unconfirmed',
            pairing: ''
        },
        doc
    };
}

function category(assigned, confirmed, seated, extra) {
    return { assigned, confirmed, seated, ...extra };
}

describe('dashboard model', () => {
    it('folds waitlist counts across all waitlist statuses and keeps each stored type', () => {
        const { foldWaitlistCounts } = model();
        const counts = foldWaitlistCounts([
            countRow('WWII', 'Active', 2),
            countRow('WWII', 'Future-Fall', 1),
            countRow('Korea', 'Future-Spring', 4),
            countRow('Cold War', 'Active', 1),
            countRow('Gulf War', 'Future-PostRestriction', 1),
            countRow('Afghanistan', 'Active', 1),
            countRow('Iraq', 'Active', 1),
            countRow('Other', 'Active', 1),
            countRow('Modern', 'Active', 3)
        ]);
        expect(counts).to.deep.equal({
            ...zeroTypes(),
            WWII: 3,
            Korea: 4,
            'Cold War': 1,
            'Gulf War': 1,
            Afghanistan: 1,
            Iraq: 1,
            Other: 1,
            Modern: 3
        });
    });

    it('ignores a status outside the waitlist and does not add a guardian total', () => {
        const { foldWaitlistCounts } = model();
        const counts = foldWaitlistCounts([
            countRow('Vietnam', 'Flown', 9),
            countRow('Vietnam', 'Removed', 4),
            countRow('Vietnam', 'Deceased', 4),
            countRow('Vietnam', 'Active', 1)
        ]);
        expect(counts.Vietnam).to.equal(1);
        expect(counts.WWII).to.equal(0);
        expect(counts).to.not.have.property('guardians');
    });

    it('oldest application date is the earliest calendar date and is only a date', () => {
        const { oldestApplicationDate } = model();
        const date = oldestApplicationDate([
            '1-2024-04-04',
            '4-1955-07-27',
            '2-1990-01-01'
        ]);
        expect(date).to.equal('1955-07-27');
        expect(date).to.be.a('string');
    });

    it('ignores a waitlist key that does not end in a date and returns null when none exist', () => {
        const { oldestApplicationDate } = model();
        expect(oldestApplicationDate(['1-undefined', '2-not-a-date'])).to.equal(null);
        expect(oldestApplicationDate([])).to.equal(null);
    });

    it('counts veterans, guardians, and crew from crew.crew_position', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 40 });
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-1', type: 'Veteran', flightName: NEXT_NAME }),
            pairingRow({ id: 'guard-1', type: 'Guardian', flightName: NEXT_NAME, crewPosition: '' }),
            pairingRow({ id: 'crew-1', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Medical Team' }),
            pairingRow({ id: 'crew-legacy', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Medical Lead' })
        ]);
        expect(summary.veterans.assigned).to.equal(1);
        expect(summary.guardians.assigned).to.equal(1);
        expect(summary.crew.assigned).to.equal(2);
        expect(summary.available_seats).to.equal(36);
    });

    it('includes nofly people in assigned counts and available seats', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 10 });
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-fly', type: 'Veteran', flightName: NEXT_NAME }),
            pairingRow({ id: 'vet-nofly', type: 'Veteran', flightName: NEXT_NAME, nofly: true }),
            pairingRow({ id: 'guard-nofly', type: 'Guardian', flightName: NEXT_NAME, nofly: true })
        ]);
        expect(summary.veterans.assigned).to.equal(2);
        expect(summary.guardians.assigned).to.equal(1);
        expect(summary.crew.assigned).to.equal(0);
        expect(summary.available_seats).to.equal(7);
    });

    it('counts confirmed, seated, mail received, and training complete on that same population', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 20 });
        const summary = summarizeFlight(flight, [
            pairingRow({
                id: 'vet-ready',
                type: 'Veteran',
                flightName: NEXT_NAME,
                confirmed: true,
                seat: '14A',
                mailReceived: true,
                nofly: true
            }),
            pairingRow({
                id: 'vet-open',
                type: 'Veteran',
                flightName: NEXT_NAME,
                seat: '   ',
                mailReceived: false
            }),
            pairingRow({
                id: 'guard-ready',
                type: 'Guardian',
                flightName: NEXT_NAME,
                confirmed: true,
                seat: '2B',
                trainingComplete: true
            }),
            pairingRow({
                id: 'guard-open',
                type: 'Guardian',
                flightName: NEXT_NAME,
                trainingComplete: false
            }),
            pairingRow({
                id: 'crew-ready',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Bus Captain',
                confirmed: true,
                seat: '1A',
                trainingComplete: true
            }),
            pairingRow({
                id: 'crew-open',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Tour Lead'
            })
        ]);
        expect(summary.veterans).to.deep.equal(category(2, 1, 1, { mail_received: 1 }));
        expect(summary.guardians).to.deep.equal(category(2, 1, 1, { training_complete: 1 }));
        expect(summary.crew).to.deep.equal(category(2, 1, 1, { training_complete: 1 }));
        expect(summary.veterans).to.not.have.property('training_complete');
        expect(summary.guardians).to.not.have.property('mail_received');
        expect(summary.crew).to.not.have.property('mail_received');
    });

    it('counts a guardian emitted twice once, and includes Removed and Deceased people', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 10 });
        const crew = pairingRow({
            id: 'crew-twice',
            type: 'Guardian',
            flightName: NEXT_NAME,
            crewPosition: 'Photographer'
        });
        const summary = summarizeFlight(flight, [
            crew,
            { ...crew, key: [NEXT_NAME, 'vet-other', 1] },
            pairingRow({ id: 'vet-removed', type: 'Veteran', flightName: NEXT_NAME, status: 'Removed' }),
            pairingRow({ id: 'vet-deceased', type: 'Veteran', flightName: NEXT_NAME, status: 'Deceased' })
        ]);
        expect(summary.crew.assigned).to.equal(1);
        expect(summary.veterans.assigned).to.equal(2);
        expect(summary.available_seats).to.equal(7);
    });

    it('counts mail received and training complete only for boolean true or the string true', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 8 });
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-text', type: 'Veteran', flightName: NEXT_NAME, mailRaw: 'TRUE' }),
            pairingRow({ id: 'vet-other', type: 'Veteran', flightName: NEXT_NAME, mailRaw: 'yes' }),
            pairingRow({ id: 'guard-text', type: 'Guardian', flightName: NEXT_NAME, trainingRaw: 'true' }),
            pairingRow({
                id: 'crew-other',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'PR',
                trainingRaw: 'yes'
            })
        ]);
        expect(summary.veterans.mail_received).to.equal(1);
        expect(summary.guardians.training_complete).to.equal(1);
        expect(summary.crew.training_complete).to.equal(0);
    });
});

describe('GET /dashboard', () => {
    let req;
    let res;
    const originalEnv = {};

    beforeEach(() => {
        if (typeof modelModule.clearDashboardCache === 'function') {
            modelModule.clearDashboardCache();
        }
        originalEnv.DB_URL = process.env.DB_URL;
        originalEnv.DB_NAME = process.env.DB_NAME;
        originalEnv.DB_USER = process.env.DB_USER;
        originalEnv.DB_PASS = process.env.DB_PASS;
        process.env.DB_URL = 'http://couch.test';
        process.env.DB_NAME = 'sshf';
        process.env.DB_USER = 'tester';
        process.env.DB_PASS = 'tester-pass';
        req = {
            user: { permissions: ['records:read'], email: 'reader@example.com' },
            dbCookie: 'AuthSession=test-cookie',
            dashboardNow: () => Date.parse('2026-12-04T15:18:00.000Z')
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    function jsonResponse(body, status = 200) {
        return {
            ok: status >= 200 && status < 300,
            status,
            json: async () => body
        };
    }

    function installFetch(pages) {
        global.fetch = sinon.stub().callsFake(async (url) => {
            const href = String(url);
            if (/_find|hf-app-review|flight_status_counts|waitlist_guardians|flight_assignment/.test(href)) {
                throw new Error(`unexpected fetch ${href}`);
            }
            for (const page of pages) {
                if (page.match(href)) {
                    return jsonResponse(page.body);
                }
            }
            throw new Error(`unmatched fetch ${href}`);
        });
    }

    function samplePages() {
        const past = flightDoc({
            id: FLIGHT_PAST,
            name: PAST_NAME,
            flightDate: '2020-05-01',
            capacity: 10,
            completed: 'false'
        });
        const next = flightDoc({
            id: FLIGHT_NEXT,
            name: NEXT_NAME,
            flightDate: '2026-11-07',
            capacity: 10,
            completed: false
        });
        const done = flightDoc({
            id: 'flight-done',
            name: 'SSHF-Test-2024',
            flightDate: '2024-01-15',
            capacity: 10,
            completed: true
        });
        const doneString = flightDoc({
            id: 'flight-done-string',
            name: 'SSHF-Test-2023',
            flightDate: '2023-06-01',
            capacity: 10,
            completed: 'true'
        });
        return [
            {
                match: (href) => href.includes('/_view/waitlist_counts'),
                body: {
                    rows: [
                        countRow('WWII', 'Active', 1),
                        countRow('Korea', 'Future-Fall', 2)
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/waitlist_veterans'),
                body: {
                    rows: [
                        { id: PERSON_ID, key: '1-2024-04-04', value: null },
                        { id: 'person-hidden-2', key: '4-1955-07-27', value: null },
                        { id: 'person-hidden-3', key: '1-undefined', value: null }
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/flights'),
                body: {
                    rows: [
                        { id: done._id, doc: done },
                        { id: next._id, doc: next },
                        { id: doneString._id, doc: doneString },
                        { id: past._id, doc: past }
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/flight_pairings') && href.includes(PAST_NAME),
                body: {
                    rows: [
                        pairingRow({
                            id: PERSON_ID,
                            type: 'Veteran',
                            flightName: PAST_NAME,
                            confirmed: true,
                            seat: '3A',
                            mailReceived: true
                        })
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/flight_pairings') && href.includes(NEXT_NAME),
                body: { rows: [] }
            }
        ];
    }

    it('queries the waitlist and flight views and returns the fixed shape', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        await getDashboard(req, res);

        expect(res.status.called).to.equal(false);
        const body = res.json.firstCall.args[0];
        expect(body).to.have.keys('generated_at', 'waitlist', 'flights');
        expect(body).to.not.have.property('widgets');
        expect(body.generated_at).to.equal('2026-12-04T15:18:00.000Z');
        expect(body.waitlist).to.have.keys('veterans', 'oldest_application_date');
        expect(body.waitlist).to.not.have.property('guardians');
        expect(body.waitlist.veterans).to.deep.equal({ ...zeroTypes(), WWII: 1, Korea: 2 });
        expect(body.waitlist.oldest_application_date).to.equal('1955-07-27');
        expect(body.flights.map((flight) => flight.id)).to.deep.equal([FLIGHT_PAST, FLIGHT_NEXT]);
        expect(body.flights[0]).to.include({
            id: FLIGHT_PAST,
            name: PAST_NAME,
            flight_date: '2020-05-01',
            capacity: 10,
            available_seats: 9
        });
        expect(body.flights[0].veterans).to.deep.equal(category(1, 1, 1, { mail_received: 1 }));
        expect(body.flights[0].guardians.assigned).to.equal(0);
        expect(body.flights[0].crew.assigned).to.equal(0);
        expect(body.flights[1].available_seats).to.equal(10);

        const hrefs = global.fetch.getCalls().map((call) => String(call.args[0]));
        const countsUrl = hrefs.find((href) => href.includes('/_view/waitlist_counts'));
        const veteransUrl = hrefs.find((href) => href.includes('/_view/waitlist_veterans'));
        const flightsUrl = hrefs.find((href) => href.includes('/_view/flights'));
        const pastUrl = hrefs.find((href) => href.includes('/_view/flight_pairings') && href.includes(PAST_NAME));
        expect(countsUrl, 'waitlist_counts').to.be.a('string');
        expect(countsUrl).to.include('group=true');
        expect(veteransUrl, 'waitlist_veterans').to.be.a('string');
        expect(veteransUrl).to.not.include('include_docs=true');
        expect(flightsUrl, 'flights').to.include('limit=500');
        expect(flightsUrl).to.include('include_docs=true');
        expect(flightsUrl).to.include('descending=true');
        const past = new URL(pastUrl);
        expect(JSON.parse(past.searchParams.get('startkey'))).to.deep.equal([PAST_NAME]);
        expect(JSON.parse(past.searchParams.get('endkey'))).to.deep.equal([`${PAST_NAME}\ufff0`]);
        expect(past.searchParams.get('include_docs')).to.equal('true');
        expect(hrefs.some((href) => href.includes(encodeURIComponent('SSHF-Test-2024')))).to.equal(false);
    });

    it('does not put person names or person ids in the payload', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        await getDashboard(req, res);
        const serialized = JSON.stringify(res.json.firstCall.args[0]);
        expect(serialized).to.not.include(PERSON_TOKEN);
        expect(serialized).to.not.include('Example');
        expect(serialized).to.not.include(PERSON_ID);
        expect(serialized).to.not.include('name_first');
        expect(serialized).to.not.include('name_last');
        expect(serialized).to.not.include('phone');
        expect(serialized).to.not.include('email');
    });

    it('returns zeros, a null date, and no flights when the views are empty', async () => {
        const getDashboard = handler();
        installFetch([
            { match: (href) => href.includes('/_view/waitlist_counts'), body: { rows: [] } },
            { match: (href) => href.includes('/_view/waitlist_veterans'), body: { rows: [] } },
            { match: (href) => href.includes('/_view/flights'), body: { rows: [] } }
        ]);
        await getDashboard(req, res);
        const body = res.json.firstCall.args[0];
        expect(res.status.called).to.equal(false);
        expect(body.waitlist.veterans).to.deep.equal(zeroTypes());
        expect(body.waitlist.oldest_application_date).to.equal(null);
        expect(body.flights).to.deep.equal([]);
    });

    it('returns 503 for a database session error and does not cache it', async () => {
        const getDashboard = handler();
        global.fetch.resolves({ ok: false, status: 401, json: async () => ({}) });
        await getDashboard(req, res);
        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');

        const callsAfterFailure = global.fetch.callCount;
        res.status.resetHistory();
        res.json.resetHistory();
        global.fetch = sinon.stub().resolves({ ok: false, status: 401, json: async () => ({}) });
        await getDashboard(req, res);
        expect(global.fetch.called).to.equal(true);
        expect(callsAfterFailure).to.be.greaterThan(0);
        expect(res.status.calledWith(503)).to.equal(true);
    });

    it('returns 500 for a failed view and does not cache it', async () => {
        const getDashboard = handler();
        global.fetch.resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'couch-view-down', error: 'internal_server_error' })
        });
        await getDashboard(req, res);
        expect(res.status.calledWith(500)).to.equal(true);
        const body = res.json.firstCall.args[0];
        expect(body).to.have.keys('error');
        expect(body.error).to.be.a('string').and.not.include('couch-view-down');

        res.status.resetHistory();
        res.json.resetHistory();
        global.fetch = sinon.stub().resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'couch-view-down', error: 'internal_server_error' })
        });
        await getDashboard(req, res);
        expect(global.fetch.called).to.equal(true);
        expect(res.status.calledWith(500)).to.equal(true);
    });

    it('serves a cached body inside 60 seconds and refreshes at 60 seconds', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        const start = Date.parse('2026-12-04T15:18:00.000Z');
        req.dashboardNow = () => start;
        await getDashboard(req, res);
        const callsAfterBuild = global.fetch.callCount;
        expect(callsAfterBuild).to.be.greaterThan(0);

        const again = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        req.dashboardNow = () => start + 59999;
        await getDashboard(req, again);
        expect(global.fetch.callCount).to.equal(callsAfterBuild);
        expect(again.json.firstCall.args[0]).to.deep.equal(res.json.firstCall.args[0]);

        req.dashboardNow = () => start + 60000;
        const later = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        await getDashboard(req, later);
        expect(global.fetch.callCount).to.be.greaterThan(callsAfterBuild);
        expect(later.json.firstCall.args[0].generated_at).to.equal('2026-12-04T15:19:00.000Z');
    });

    it('returns the same body to two records:read callers without a second fetch', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        await getDashboard(req, res);
        const callsAfterBuild = global.fetch.callCount;
        const other = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        await getDashboard({
            ...req,
            user: { permissions: ['records:read'], email: 'other-reader@example.com' }
        }, other);
        expect(global.fetch.callCount).to.equal(callsAfterBuild);
        expect(other.json.firstCall.args[0]).to.deep.equal(res.json.firstCall.args[0]);
    });
});
