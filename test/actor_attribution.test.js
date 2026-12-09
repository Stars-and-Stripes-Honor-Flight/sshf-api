/**
 * Actor attribution on record history.
 *
 * A signed-in writer's Google profile given_name and family_name are chosen
 * by the account holder. History lines and metadata.updated_by (and
 * created_by when the save stamps a new record) must identify the verified
 * account email and the stable account id from userinfo (`id`) or tokeninfo
 * (`user_id`). A display name alone is not an identity.
 *
 * These tests fail while the profile name is the only actor stored.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { createAuthenticator } from '../utils/authenticate.js';
import { applyStatusChange } from '../models/flight_status_update.js';
import { createFlight, updateFlight } from '../routes/flights.js';
import { addVeteransToFlight } from '../routes/flight-assignments.js';
import { updateDocument } from '../routes/docs.js';
import {
    createVeteran,
    updateVeteran,
    updateVeteranSeat,
    updateVeteranBus,
    updateVeteranMailCallReceived,
    updateVeteranMailCallAdopt,
    updateVeteranMailCallNotes,
    updateVeteranMedicalForm,
    updateVeteranMedicalReview,
    updateVeteranVaccinated,
    updateVeteranHomecomingDestination,
    updateVeteranApparelShirtSize,
    updateVeteranApparelJacketSize,
    updateVeteranApparelNotes
} from '../routes/veterans.js';
import {
    createGuardian,
    updateGuardian,
    updateGuardianSeat,
    updateGuardianBus,
    updateGuardianTrainingNotes,
    updateGuardianTrainingComplete,
    updateGuardianWaiver,
    updateGuardianTrainingSeeDoc,
    updateGuardianVaccinated,
    updateGuardianMedicalForm,
    updateGuardianPaid,
    updateGuardianBooksOrdered,
    updateGuardianApparelShirtSize,
    updateGuardianApparelJacketSize,
    updateGuardianApparelNotes
} from '../routes/guardians.js';
import {
    updateReviewApplicationStatus,
    acceptReviewApplication
} from '../routes/review-applications.js';
import { clearSessionCache, clearReviewSessionCache } from '../utils/db.js';

const CLIENT_ID = '111111111111-ourapp.apps.googleusercontent.com';
const ACTOR_EMAIL = 'writer@example.org';
const ACTOR_ID = '104827364510482736451';
const DISPLAY_FIRST = 'Pat';
const DISPLAY_LAST = 'Victim';
const DISPLAY_NAME = `${DISPLAY_FIRST} ${DISPLAY_LAST}`;
const FORGED_ACTOR = 'Real Colleague';
const ORIGINAL_ACTOR = 'Original Recorder';

const USERINFO = {
    id: ACTOR_ID,
    email: ACTOR_EMAIL,
    verified_email: true,
    given_name: DISPLAY_FIRST,
    family_name: DISPLAY_LAST,
    name: DISPLAY_NAME
};

function personAddress() {
    return {
        street: '123 Main St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        county: 'Sangamon',
        phone_day: '217-555-1234'
    };
}

function veteranDoc(overrides = {}) {
    return {
        _id: 'veteran-1',
        _rev: '1-abc',
        type: 'Veteran',
        name: { first: 'John', last: 'Smith' },
        address: personAddress(),
        flight: {
            id: 'None',
            status: 'Active',
            seat: '',
            bus: 'None',
            history: [{
                id: '2020-01-01T00:00:00Z',
                change: `changed bus from: None to: Alpha1 by: ${ORIGINAL_ACTOR}`
            }]
        },
        medical: { form: false },
        call: { history: [] },
        guardian: { history: [] },
        metadata: {
            created_at: '2020-01-01T00:00:00Z',
            created_by: ORIGINAL_ACTOR,
            updated_at: '2020-01-01T00:00:00Z',
            updated_by: ORIGINAL_ACTOR
        },
        ...overrides
    };
}

function guardianDoc(overrides = {}) {
    return {
        _id: 'guardian-1',
        _rev: '1-abc',
        type: 'Guardian',
        name: { first: 'Gina', last: 'Guide' },
        address: personAddress(),
        flight: {
            id: 'None',
            status: 'Active',
            seat: '',
            bus: 'None',
            history: [{
                id: '2020-01-01T00:00:00Z',
                change: `changed bus from: None to: Alpha1 by: ${ORIGINAL_ACTOR}`
            }]
        },
        veteran: { pairings: [], history: [] },
        call: { history: [] },
        metadata: {
            created_at: '2020-01-01T00:00:00Z',
            created_by: ORIGINAL_ACTOR,
            updated_at: '2020-01-01T00:00:00Z',
            updated_by: ORIGINAL_ACTOR
        },
        ...overrides
    };
}

function veteranAppDoc() {
    return {
        _id: 'app-1',
        _rev: '3-xyz',
        type: 'VeteranApp',
        date_time: '2024-03-05 14:22:01',
        ip_address: '203.0.113.9',
        'First-Name': 'John',
        'Middle-Name': 'Q',
        'Last-Name': 'Public',
        Nickname: 'Jack',
        Street: '123 Main St',
        City: 'Madison',
        County: 'Dane',
        State: 'wi',
        Zip: '53703',
        'Primary-Phone': '(608) 555-1234',
        'Mobile-Phone': '6085555678',
        from_email: 'john@example.com',
        'Date-Of-Birth': '05/17/1948',
        Gender: 'Male',
        'Shirt-Size': 'XL',
        Conflict: 'Vietnam',
        'Branch-of-Service': 'Army',
        'Service-Dates': '1966-1968',
        Rank: 'SGT',
        'Emergency-Contact-Name': 'Jane Public',
        'Emergency-Contact-Phone': '608-555-9999',
        'Emergency-Contact-Email': 'jane@example.com',
        'medical-wheelchair': 'Yes',
        'medical-oxygen': 'No',
        'Guardian-Preference': 'Son Bob',
        'Preferred-Guardian-Phone-Number': '6085550000',
        'Preferred-Guardian-Email': 'bob@example.com',
        app_status: 'New',
        app_status_note: '',
        metadata: {
            created_at: '2024-03-05T14:22:01Z',
            created_by: 'Online App',
            updated_at: '',
            updated_by: ''
        }
    };
}

function assertAccountableActor(text, label) {
    expect(text, label).to.be.a('string');
    expect(text, `${label} includes the verified email`).to.include(ACTOR_EMAIL);
    expect(text, `${label} includes the stable account id`).to.include(ACTOR_ID);
    expect(text, `${label} is not the profile name alone`).to.not.equal(DISPLAY_NAME);
    expect(text, `${label} is not a client-supplied name`).to.not.equal(FORGED_ACTOR);
    expect(text, `${label} does not attribute the change to the forged name`).to.not.include(FORGED_ACTOR);
}

function newHistoryLines(history, priorCount) {
    expect(history, 'history').to.be.an('array');
    expect(history.length, 'a new history line was appended').to.be.greaterThan(priorCount);
    return history.slice(priorCount);
}

describe('record history attributes the verified account, not the profile name', () => {
    const originalEnv = {};
    let req;
    let res;
    let puts;

    before(() => {
        for (const key of ['GOOGLE_CLIENT_ID', 'ALLOWED_CLIENT_IDS', 'ALLOWED_EMAIL_DOMAINS', 'DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME', 'K_SERVICE']) {
            originalEnv[key] = process.env[key];
        }
        process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
        delete process.env.ALLOWED_CLIENT_IDS;
        delete process.env.ALLOWED_EMAIL_DOMAINS;
        delete process.env.K_SERVICE;
        process.env.DB_URL = 'http://couch.test';
        process.env.DB_NAME = 'logistics';
        process.env.REVIEW_DB_URL = 'http://couch.test';
        process.env.REVIEW_DB_NAME = 'review';
    });

    after(() => {
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    beforeEach(async () => {
        clearSessionCache();
        clearReviewSessionCache();
        puts = [];
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };

        const authenticate = createAuthenticator({
            getTokenInfo: async () => ({
                aud: CLIENT_ID,
                email: ACTOR_EMAIL,
                email_verified: true,
                user_id: ACTOR_ID
            }),
            getUserInfo: async () => ({ ...USERINFO }),
            getGroupMemberships: async () => [],
            cache: { get: () => undefined, set: () => {} }
        });
        const authReq = { headers: { authorization: 'Bearer placeholder-token' } };
        const authRes = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        const next = sinon.spy();
        await authenticate(authReq, authRes, next);
        expect(next.calledOnce, 'authentication succeeded').to.equal(true);
        expect(authReq.user.firstName).to.equal(DISPLAY_FIRST);
        expect(authReq.user.lastName).to.equal(DISPLAY_LAST);
        expect(authReq.user.email).to.equal(ACTOR_EMAIL);

        req = {
            params: { id: 'veteran-1' },
            body: {},
            user: authReq.user,
            dbCookie: 'AuthSession=logistics',
            reviewDbCookie: 'AuthSession=review'
        };
    });

    afterEach(() => {
        sinon.restore();
    });

    function installDocFetch(docsById) {
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            if (options?.method === 'PUT' || options?.method === 'POST') {
                const body = JSON.parse(options.body);
                puts.push(body);
                return {
                    ok: true,
                    status: 201,
                    json: async () => ({ ok: true, id: body._id || 'new-id', rev: '2-rev' })
                };
            }
            const path = String(url).split('?')[0];
            const id = decodeURIComponent(path.split('/').pop());
            const doc = docsById[id];
            if (!doc) {
                return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
            }
            return { ok: true, status: 200, json: async () => structuredClone(doc) };
        });
    }

    it('stores the verified email and account id when a veteran seat, bus, or medical flag changes', async () => {
        const stored = veteranDoc();
        installDocFetch({ 'veteran-1': stored });
        req.body = {
            ...veteranDoc(),
            flight: {
                ...stored.flight,
                seat: '4A',
                history: [{
                    id: '2024-01-01T00:00:00Z',
                    change: `changed seat from: 1A to: 2A by: ${FORGED_ACTOR}`
                }]
            },
            medical: { form: true },
            metadata: {
                created_at: '1999-01-01T00:00:00Z',
                created_by: FORGED_ACTOR,
                updated_at: '1999-01-01T00:00:00Z',
                updated_by: FORGED_ACTOR
            }
        };

        await updateVeteran(req, res);

        expect(res.status.called, 'update succeeded').to.equal(false);
        const saved = puts[0];
        expect(saved.metadata.created_by).to.equal(ORIGINAL_ACTOR);
        assertAccountableActor(saved.metadata.updated_by, 'veteran updated_by');
        const added = newHistoryLines(saved.flight.history, stored.flight.history.length);
        expect(added.some((entry) => entry.change.includes('seat'))).to.equal(true);
        expect(added.some((entry) => entry.change.includes('medical form'))).to.equal(true);
        for (const entry of added) {
            assertAccountableActor(entry.change, 'veteran flight history');
        }
        expect(saved.flight.history[0].change).to.include(ORIGINAL_ACTOR);
    });

    it('stamps created_by and updated_by with the account when a veteran is created', async () => {
        installDocFetch({});
        req.body = {
            type: 'Veteran',
            name: { first: 'John', last: 'Smith' },
            address: personAddress(),
            metadata: { created_by: FORGED_ACTOR, updated_by: FORGED_ACTOR }
        };

        await createVeteran(req, res);

        expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
        assertAccountableActor(puts[0].metadata.created_by, 'veteran created_by');
        assertAccountableActor(puts[0].metadata.updated_by, 'veteran updated_by');
    });

    const veteranFieldWrites = [
        ['seat', updateVeteranSeat, '12A'],
        ['bus', updateVeteranBus, 'Alpha1'],
        ['mail call received', updateVeteranMailCallReceived, true],
        ['mail call adopt', updateVeteranMailCallAdopt, true],
        ['mail call notes', updateVeteranMailCallNotes, 'left a note'],
        ['medical form', updateVeteranMedicalForm, true],
        ['medical review', updateVeteranMedicalReview, 'reviewed'],
        ['vaccinated', updateVeteranVaccinated, true],
        ['homecoming destination', updateVeteranHomecomingDestination, 'Home'],
        ['shirt size', updateVeteranApparelShirtSize, 'M'],
        ['jacket size', updateVeteranApparelJacketSize, 'M'],
        ['apparel notes', updateVeteranApparelNotes, 'note']
    ];

    for (const [label, handler, value] of veteranFieldWrites) {
        it(`stamps the account on a veteran ${label} patch`, async () => {
            installDocFetch({ 'veteran-1': veteranDoc() });
            req.body = { value, updated_by: FORGED_ACTOR };

            await handler(req, res);

            expect(res.status.called, `${label} response ${JSON.stringify(res.json.firstCall?.args?.[0])}`).to.equal(false);
            const saved = puts[0];
            assertAccountableActor(saved.metadata.updated_by, `veteran ${label} updated_by`);
            const histories = [saved.flight?.history, saved.call?.history].filter(Array.isArray);
            const added = histories.flatMap((history) => history.filter((entry) => !String(entry.change).includes(ORIGINAL_ACTOR)));
            expect(added.length, `${label} history`).to.be.greaterThan(0);
            for (const entry of added) {
                assertAccountableActor(entry.change, `veteran ${label} history`);
            }
        });
    }

    it('stamps the account on a guardian update, including a new pairing history line', async () => {
        const stored = guardianDoc();
        const veteran = veteranDoc();
        installDocFetch({ 'guardian-1': stored, 'veteran-1': veteran });
        req.params.id = 'guardian-1';
        req.body = {
            ...guardianDoc(),
            flight: { ...stored.flight, status: 'Flown', history: [{ id: '2024-01-01T00:00:00Z', change: `by: ${FORGED_ACTOR}` }] },
            veteran: { pairings: [{ id: 'veteran-1', name: 'John Smith' }], history: [] },
            metadata: { created_by: FORGED_ACTOR, updated_by: FORGED_ACTOR }
        };

        await updateGuardian(req, res);

        expect(res.status.called, JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(false);
        const savedGuardian = puts.find((body) => body.type === 'Guardian');
        const savedVeteran = puts.find((body) => body.type === 'Veteran');
        assertAccountableActor(savedGuardian.metadata.updated_by, 'guardian updated_by');
        const guardianFlightAdded = newHistoryLines(savedGuardian.flight.history, stored.flight.history.length);
        expect(guardianFlightAdded.some((entry) => entry.change.includes('status'))).to.equal(true);
        for (const entry of guardianFlightAdded) {
            assertAccountableActor(entry.change, 'guardian flight history');
        }
        const pairingLines = savedGuardian.veteran.history.filter((entry) => entry.change.includes('paired to'));
        expect(pairingLines.length).to.equal(1);
        assertAccountableActor(pairingLines[0].change, 'guardian pairing history');
        assertAccountableActor(savedVeteran.metadata.updated_by, 'paired veteran updated_by');
        const veteranPairing = savedVeteran.guardian.history.filter((entry) => entry.change.includes('paired to'));
        expect(veteranPairing.length).to.equal(1);
        assertAccountableActor(veteranPairing[0].change, 'veteran pairing history');
        expect(savedGuardian.metadata.created_by).to.equal(ORIGINAL_ACTOR);
    });

    it('stamps created_by and updated_by with the account when a guardian is created', async () => {
        installDocFetch({});
        req.body = {
            type: 'Guardian',
            name: { first: 'Gina', last: 'Guide' },
            address: personAddress(),
            metadata: { created_by: FORGED_ACTOR, updated_by: FORGED_ACTOR }
        };

        await createGuardian(req, res);

        expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
        assertAccountableActor(puts[0].metadata.created_by, 'guardian created_by');
        assertAccountableActor(puts[0].metadata.updated_by, 'guardian updated_by');
    });

    const guardianFieldWrites = [
        ['seat', updateGuardianSeat, '12A'],
        ['bus', updateGuardianBus, 'Alpha1'],
        ['training notes', updateGuardianTrainingNotes, 'done'],
        ['training complete', updateGuardianTrainingComplete, true],
        ['waiver', updateGuardianWaiver, true],
        ['training see doc', updateGuardianTrainingSeeDoc, true],
        ['vaccinated', updateGuardianVaccinated, true],
        ['medical form', updateGuardianMedicalForm, true],
        ['paid', updateGuardianPaid, true],
        ['books ordered', updateGuardianBooksOrdered, 1],
        ['shirt size', updateGuardianApparelShirtSize, 'M'],
        ['jacket size', updateGuardianApparelJacketSize, 'M'],
        ['apparel notes', updateGuardianApparelNotes, 'note']
    ];

    for (const [label, handler, value] of guardianFieldWrites) {
        it(`stamps the account on a guardian ${label} patch`, async () => {
            installDocFetch({ 'guardian-1': guardianDoc() });
            req.params.id = 'guardian-1';
            req.body = { value, updated_by: FORGED_ACTOR };

            await handler(req, res);

            expect(res.status.called, `${label} response ${JSON.stringify(res.json.firstCall?.args?.[0])}`).to.equal(false);
            const saved = puts[0];
            assertAccountableActor(saved.metadata.updated_by, `guardian ${label} updated_by`);
            const added = (saved.flight?.history || []).filter((entry) => !String(entry.change).includes(ORIGINAL_ACTOR));
            expect(added.length, `${label} history`).to.be.greaterThan(0);
            for (const entry of added) {
                assertAccountableActor(entry.change, `guardian ${label} history`);
            }
        });
    }

    it('stamps the account when veterans and paired guardians are added to a flight', async () => {
        const guardianId = 'g'.repeat(32);
        const flight = {
            _id: 'flight-1',
            _rev: '1-abc',
            type: 'Flight',
            name: 'May 2026',
            completed: false,
            flight_date: '2026-05-01',
            capacity: 20
        };
        const veteran = veteranDoc({
            _id: 'veteran-1',
            flight: { id: 'None', history: [] },
            guardian: { id: guardianId }
        });
        const guardian = guardianDoc({
            _id: guardianId,
            flight: { id: 'None' }
        });
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            if (options?.method === 'PUT') {
                const body = JSON.parse(options.body);
                puts.push(body);
                return { ok: true, status: 200, json: async () => ({ ok: true, id: body._id, rev: '2-rev' }) };
            }
            const text = String(url);
            if (text.includes('_view')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        rows: [{
                            id: 'veteran-1',
                            key: '',
                            value: '',
                            doc: structuredClone(veteran)
                        }]
                    })
                };
            }
            if (text.endsWith('/flight-1')) {
                return { ok: true, status: 200, json: async () => structuredClone(flight) };
            }
            if (text.endsWith(`/${guardianId}`)) {
                return { ok: true, status: 200, json: async () => structuredClone(guardian) };
            }
            return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
        });
        req.params.id = 'flight-1';
        req.body = { veteranCount: 1 };

        await addVeteransToFlight(req, res);

        expect(res.status.called, JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(false);
        const savedVeteran = puts.find((body) => body._id === 'veteran-1');
        const savedGuardian = puts.find((body) => body._id === guardianId);
        assertAccountableActor(savedVeteran.metadata.updated_by, 'flight assignment veteran updated_by');
        assertAccountableActor(savedVeteran.flight.history.at(-1).change, 'flight assignment veteran history');
        assertAccountableActor(savedGuardian.metadata.updated_by, 'flight assignment guardian updated_by');
        assertAccountableActor(savedGuardian.flight.history.at(-1).change, 'flight assignment guardian history');
    });

    it('stamps the account on flight create and update', async () => {
        installDocFetch({
            'flight-1': {
                _id: 'flight-1',
                _rev: '1-abc',
                type: 'Flight',
                name: 'May 2026',
                flight_date: '2026-05-01',
                capacity: 20,
                completed: false,
                metadata: {
                    created_at: '2020-01-01T00:00:00Z',
                    created_by: ORIGINAL_ACTOR,
                    updated_at: '2020-01-01T00:00:00Z',
                    updated_by: ORIGINAL_ACTOR
                }
            }
        });
        req.body = {
            type: 'Flight',
            name: 'May 2026',
            flight_date: '2026-05-01',
            capacity: 20,
            metadata: { created_by: FORGED_ACTOR, updated_by: FORGED_ACTOR }
        };

        await createFlight(req, res);

        expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
        assertAccountableActor(puts[0].metadata.created_by, 'flight created_by');
        assertAccountableActor(puts[0].metadata.updated_by, 'flight created updated_by');

        puts.length = 0;
        req.params.id = 'flight-1';
        req.body = {
            _id: 'flight-1',
            _rev: '1-abc',
            type: 'Flight',
            name: 'May 2026',
            flight_date: '2026-05-01',
            capacity: 24,
            completed: false,
            metadata: { created_by: FORGED_ACTOR, updated_by: FORGED_ACTOR }
        };
        await updateFlight(req, res);

        expect(puts[0].metadata.created_by).to.equal(ORIGINAL_ACTOR);
        assertAccountableActor(puts[0].metadata.updated_by, 'flight updated_by');
    });

    it('stamps the account when a flight status change rewrites veteran and guardian history', () => {
        const veteran = veteranDoc();
        applyStatusChange(veteran, 'Flown', req.user);
        assertAccountableActor(veteran.metadata.updated_by, 'status change veteran updated_by');
        assertAccountableActor(veteran.flight.history.at(-1).change, 'status change veteran history');

        const guardian = guardianDoc();
        applyStatusChange(guardian, 'Flown', req.user);
        assertAccountableActor(guardian.metadata.updated_by, 'status change guardian updated_by');
        assertAccountableActor(guardian.flight.history.at(-1).change, 'status change guardian history');
    });

    it('stamps the account on a generic document update', async () => {
        const stored = veteranDoc();
        installDocFetch({ 'veteran-1': stored });
        req.body = {
            ...veteranDoc(),
            _id: 'veteran-1',
            flight: { ...stored.flight, seat: '4A' },
            metadata: { created_by: FORGED_ACTOR, updated_by: FORGED_ACTOR }
        };

        await updateDocument(req, res);

        expect(res.status.called, JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(false);
        assertAccountableActor(puts[0].metadata.updated_by, 'generic document updated_by');
        const added = newHistoryLines(puts[0].flight.history, stored.flight.history.length);
        for (const entry of added) {
            assertAccountableActor(entry.change, 'generic document history');
        }
        expect(puts[0].metadata.created_by).to.equal(ORIGINAL_ACTOR);
    });

    it('stamps the account on review status changes and on the accepted logistics record', async () => {
        const app = veteranAppDoc();
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            if (options?.method === 'PUT') {
                const body = JSON.parse(options.body);
                puts.push(body);
                return { ok: true, status: 200, json: async () => ({ ok: true, id: body._id || 'app-1', rev: '4-rev' }) };
            }
            const text = String(url);
            if (text.includes('/review/')) {
                return { ok: true, status: 200, json: async () => structuredClone(app) };
            }
            return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
        });
        req.params.id = 'app-1';
        req.body = { app_status: 'Hold', updated_by: FORGED_ACTOR };

        await updateReviewApplicationStatus(req, res);

        expect(res.status.calledWith(200), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
        assertAccountableActor(puts[0].metadata.updated_by, 'review status updated_by');
        expect(puts[0].metadata.created_by).to.equal('Online App');

        puts.length = 0;
        req.body = {};
        await acceptReviewApplication(req, res);

        expect(res.status.calledWith(200), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
        const logistics = puts.find((body) => body.type === 'Veteran');
        const review = puts.find((body) => body.type === 'VeteranApp');
        assertAccountableActor(logistics.metadata.updated_by, 'accepted veteran updated_by');
        assertAccountableActor(logistics.metadata.created_by, 'accepted veteran created_by');
        assertAccountableActor(review.metadata.updated_by, 'accepted application updated_by');
    });
});
