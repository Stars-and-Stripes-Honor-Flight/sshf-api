/**
 * Application date used for waitlist order must come from the server clock.
 *
 * A client-supplied date_time on website intake is stored, kept across reviewer
 * saves, and copied to the logistics record as app_date. These tests follow
 * that path and require the server timestamp instead. They fail while a
 * client timestamp can move someone ahead of an earlier application.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import {
    createReviewApplication,
    updateReviewApplication,
    acceptReviewApplication
} from '../routes/review-applications.js';
import { addVeteransToFlight } from '../routes/flight-assignments.js';
import { getWaitlist } from '../routes/waitlist.js';
import { clearSessionCache, clearReviewSessionCache } from '../utils/db.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_INSTANT = Date.UTC(2026, 5, 15, 15, 4, 5);
const SERVER_DATE_TIME = '2026-06-15 15:04:05';
const SERVER_DATE = '2026-06-15';
const EARLIER_APP_DATE = '2026-06-10';
const REVIEW_BASE = 'http://review:5984/hf_apps';
const MAIN_BASE = 'http://main:5984/hf';

const VIEW_SOURCES = {
    waitlist_veterans_active: readFileSync(
        join(repoRoot, 'couchdb/design/basic/views/waitlist_veterans_active/map.js'),
        'utf8'
    ),
    waitlist_veterans: readFileSync(
        join(repoRoot, 'couchdb/design/basic/views/waitlist_veterans/map.js'),
        'utf8'
    ),
    waitlist_guardians: readFileSync(
        join(repoRoot, 'couchdb/design/basic/views/waitlist_guardians/map.js'),
        'utf8'
    )
};

const stringCollator = new Intl.Collator('en', {
    usage: 'sort',
    sensitivity: 'variant'
});

function couchTypeRank(value) {
    if (value === null) {
        return 0;
    }
    if (typeof value === 'boolean') {
        return 1;
    }
    if (typeof value === 'number') {
        return 2;
    }
    if (typeof value === 'string') {
        return 3;
    }
    if (Array.isArray(value)) {
        return 4;
    }
    if (typeof value === 'object') {
        return 5;
    }
    return 6;
}

function couchCompare(left, right) {
    const rankDifference = couchTypeRank(left) - couchTypeRank(right);
    if (rankDifference !== 0) {
        return rankDifference;
    }
    if (left === null || typeof left === 'boolean' || typeof left === 'number') {
        if (left === right) {
            return 0;
        }
        return left > right ? 1 : -1;
    }
    if (typeof left === 'string') {
        return stringCollator.compare(left, right);
    }
    if (Array.isArray(left)) {
        const length = Math.min(left.length, right.length);
        for (let index = 0; index < length; index += 1) {
            const compared = couchCompare(left[index], right[index]);
            if (compared !== 0) {
                return compared;
            }
        }
        return left.length - right.length;
    }
    const leftKeys = Object.keys(left).sort((a, b) => stringCollator.compare(a, b));
    const rightKeys = Object.keys(right).sort((a, b) => stringCollator.compare(a, b));
    const length = Math.min(leftKeys.length, rightKeys.length);
    for (let index = 0; index < length; index += 1) {
        const keyCompared = stringCollator.compare(leftKeys[index], rightKeys[index]);
        if (keyCompared !== 0) {
            return keyCompared;
        }
        const valueCompared = couchCompare(left[leftKeys[index]], right[rightKeys[index]]);
        if (valueCompared !== 0) {
            return valueCompared;
        }
    }
    return leftKeys.length - rightKeys.length;
}

function orderedIds(viewName, docs) {
    const rows = [];
    let currentId = null;
    const context = createContext({
        emit(key, value) {
            rows.push({
                id: currentId,
                key: JSON.parse(JSON.stringify(key)),
                value
            });
        }
    });
    const mapFn = runInContext(`(${VIEW_SOURCES[viewName]})`, context, { filename: `${viewName}.js` });
    for (const doc of docs) {
        currentId = doc._id;
        mapFn(doc);
    }
    rows.sort((left, right) => {
        const keyOrder = couchCompare(left.key, right.key);
        if (keyOrder !== 0) {
            return keyOrder;
        }
        return couchCompare(left.id, right.id);
    });
    return rows;
}

function jsonResult(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function veteranIntake(dateTime) {
    return {
        type: 'VeteranApp',
        date_time: dateTime,
        ip_address: '203.0.113.9',
        'First-Name': 'Ada',
        'Middle-Name': 'Q',
        'Last-Name': 'Queue',
        Nickname: '',
        Street: '1 Main St',
        City: 'Madison',
        County: 'Dane',
        State: 'WI',
        Zip: '53703',
        'Primary-Phone': '6085551234',
        'Mobile-Phone': '6085555678',
        from_email: 'ada@example.com',
        'Date-Of-Birth': '05/17/1948',
        Gender: 'Female',
        'Shirt-Size': 'XL',
        Conflict: 'WWII',
        'Branch-of-Service': 'Army',
        'Service-Dates': '1944-1945',
        Rank: 'SGT',
        'Emergency-Contact-Name': 'Bea Queue',
        'Emergency-Contact-Phone': '6085559999',
        'Emergency-Contact-Email': 'bea@example.com',
        'medical-wheelchair': 'No',
        'medical-oxygen': 'No',
        'Guardian-Preference': '',
        'Preferred-Guardian-Phone-Number': '',
        'Preferred-Guardian-Email': ''
    };
}

function guardianIntake(dateTime) {
    return {
        type: 'GuardianApp',
        date_time: dateTime,
        ip_address: '203.0.113.10',
        'First-Name': 'Bea',
        'Last-Name': 'Queue',
        Street: '1 Main St',
        City: 'Madison',
        County: 'Dane',
        State: 'WI',
        Zip: '53703',
        'Primary-Phone': '6085551234',
        from_email: 'bea@example.com',
        'Date-Of-Birth': '05/17/1960',
        Gender: 'Female',
        'Shirt-Size': 'XL',
        'Veteran-Preference': 'Father',
        'Emergency-Contact-Name': 'Ada Queue',
        'Emergency-Contact-Phone': '6085559999',
        'Emergency-Contact-Email': 'ada@example.com'
    };
}

function reviewerEdit(type) {
    const body = {
        date_time: '1990-01-01 00:00:00',
        app_date: '1990-01-01',
        name: { first: 'Ada', last: 'Queue' },
        address: {
            street: '1 Main St',
            city: 'Madison',
            county: 'Dane',
            state: 'WI',
            zip: '53703',
            phone_day: '608-555-1234',
            phone_mbl: '',
            email: 'ada@example.com'
        },
        birth_date: '1948-05-17',
        gender: 'F',
        shirt: { size: 'XL' },
        app_status: 'New',
        app_status_note: 'reviewed'
    };
    if (type === 'VeteranApp') {
        body.name.first = 'Ada';
        body.vet_type = 'Vietnam';
        body.service = { branch: 'Army', dates: '1944-1945', rank: 'SGT' };
        body.medical = { usesWheelchair: false, requiresOxygen: false };
    } else {
        body.name.first = 'Bea';
        body.birth_date = '1960-05-17';
        body.address.email = 'bea@example.com';
        body.veteran = { pref_notes: 'Father' };
    }
    return body;
}

function installDatabases() {
    const reviewDocs = new Map();
    const mainDocs = new Map();

    global.fetch = async (url, options = {}) => {
        const method = options.method || 'GET';
        const href = String(url);
        const body = options.body ? JSON.parse(options.body) : null;

        if (href === REVIEW_BASE && method === 'POST') {
            const id = body.type === 'GuardianApp' ? 'attacker-guardian' : 'attacker-veteran';
            reviewDocs.set(id, { ...body, _id: id, _rev: '1-intake' });
            return jsonResult(201, { id, rev: '1-intake' });
        }

        if (href.startsWith(`${REVIEW_BASE}/`)) {
            const id = decodeURIComponent(href.slice(REVIEW_BASE.length + 1));
            if (method === 'GET') {
                const doc = reviewDocs.get(id);
                return doc ? jsonResult(200, doc) : jsonResult(404, { error: 'not_found' });
            }
            if (method === 'PUT') {
                const rev = '2-review';
                reviewDocs.set(id, { ...body, _id: id, _rev: rev });
                return jsonResult(201, { id, rev });
            }
        }

        if (href.startsWith(`${MAIN_BASE}/`)) {
            const id = decodeURIComponent(href.slice(MAIN_BASE.length + 1));
            if (method === 'GET') {
                const doc = mainDocs.get(id);
                return doc ? jsonResult(200, doc) : jsonResult(404, { error: 'not_found' });
            }
            if (method === 'PUT') {
                const rev = '1-main';
                mainDocs.set(id, { ...body, _id: id, _rev: rev });
                return jsonResult(201, { id, rev });
            }
        }

        throw new Error(`Unexpected database request ${method} ${href}`);
    };

    return { reviewDocs, mainDocs };
}

function handlerReq(id) {
    return {
        params: { id },
        query: {},
        body: {},
        user: { firstName: 'Review', lastName: 'User' },
        dbCookie: 'AuthSession=main',
        reviewDbCookie: 'AuthSession=review'
    };
}

function handlerRes() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

function requireStatus(res, status) {
    const payload = res.json.firstCall?.args?.[0];
    expect(res.status.calledWith(status), JSON.stringify(payload)).to.equal(true);
    return payload;
}

async function submitAndAccept(intake) {
    const databases = installDatabases();
    const createReq = handlerReq('');
    const createRes = handlerRes();
    createReq.body = intake;
    await createReviewApplication(createReq, createRes);
    const created = requireStatus(createRes, 201);
    const storedIntake = databases.reviewDocs.get(created._id);

    const updateReq = handlerReq(created._id);
    const updateRes = handlerRes();
    updateReq.body = reviewerEdit(intake.type);
    await updateReviewApplication(updateReq, updateRes);
    const updated = requireStatus(updateRes, 200);
    const storedReview = databases.reviewDocs.get(created._id);

    const acceptReq = handlerReq(created._id);
    const acceptRes = handlerRes();
    await acceptReviewApplication(acceptReq, acceptRes);
    requireStatus(acceptRes, 200);
    const record = databases.mainDocs.get(created._id);

    const reacceptReq = handlerReq(created._id);
    const reacceptRes = handlerRes();
    await acceptReviewApplication(reacceptReq, reacceptRes);
    requireStatus(reacceptRes, 200);
    const reaccepted = databases.mainDocs.get(created._id);

    return { created, storedIntake, updated, storedReview, record, reaccepted };
}

describe('client submission time cannot jump the waitlist', () => {
    const originalEnv = {};
    let clock;

    before(() => {
        for (const key of ['DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME']) {
            originalEnv[key] = process.env[key];
        }
        process.env.DB_URL = 'http://main:5984';
        process.env.DB_NAME = 'hf';
        process.env.REVIEW_DB_URL = 'http://review:5984';
        process.env.REVIEW_DB_NAME = 'hf_apps';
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

    beforeEach(() => {
        clearSessionCache();
        clearReviewSessionCache();
        clock = sinon.useFakeTimers({ now: SERVER_INSTANT, toFake: ['Date'] });
    });

    afterEach(() => {
        clock.restore();
        sinon.restore();
    });

    for (const clientDateTime of [
        '  2026-06-01 08:00:00  ',
        '2001-01-01T00:00:00.000Z',
        '2001-01-01'
    ]) {
        it(`keeps a veteran who applied on ${EARLIER_APP_DATE} ahead of intake date_time ${JSON.stringify(clientDateTime)}`, async () => {
            const accepted = await submitAndAccept(veteranIntake(clientDateTime));
            const attacker = accepted.record;
            expect(attacker.vet_type).to.equal('Vietnam');
            expect(attacker.type).to.equal('Veteran');
            expect(attacker.flight.status).to.equal('Active');
            expect(attacker.flight.id).to.equal('None');

            const honest = {
                _id: 'honest-veteran',
                type: 'Veteran',
                vet_type: 'Vietnam',
                app_date: EARLIER_APP_DATE,
                flight: { id: 'None', status: 'Active', group: '' }
            };
            const docs = [attacker, honest];
            const activeRows = orderedIds('waitlist_veterans_active', docs);
            const broadRows = orderedIds('waitlist_veterans', docs);
            const flightReq = handlerReq('flight-1');
            flightReq.body = { veteranCount: 1 };
            const flightRes = handlerRes();
            const savedVeterans = [];
            global.fetch = async (url, options = {}) => {
                const href = String(url);
                const method = options.method || 'GET';
                if (href.includes('waitlist_veterans_active')) {
                    const query = new URLSearchParams(href.slice(href.indexOf('?') + 1));
                    expect(query.get('descending')).to.equal('false');
                    expect(query.get('limit')).to.equal('1');
                    expect(query.get('include_docs')).to.equal('true');
                    return jsonResult(200, {
                        rows: activeRows.slice(0, 1).map((row) => ({
                            id: row.id,
                            key: row.key,
                            value: row.value,
                            doc: docs.find((doc) => doc._id === row.id)
                        }))
                    });
                }
                if (method === 'PUT') {
                    savedVeterans.push(JSON.parse(options.body));
                    return jsonResult(201, { id: savedVeterans.at(-1)._id, rev: '2-flight' });
                }
                return jsonResult(200, {
                    _id: 'flight-1',
                    _rev: '1-flight',
                    type: 'Flight',
                    name: 'SSHF-Jun2026',
                    completed: false
                });
            };

            await addVeteransToFlight(flightReq, flightRes);
            expect(flightRes.status.called, JSON.stringify(flightRes.json.firstCall?.args?.[0])).to.equal(false);
            expect(flightRes.json.firstCall.args[0].added.veterans).to.equal(1);

            const pageReq = handlerReq('');
            pageReq.query = { type: 'veterans', limit: 20 };
            pageReq.dbCookie = 'AuthSession=main';
            const pageRes = handlerRes();
            global.fetch = async (url) => {
                const href = String(url);
                expect(href).to.include('/_design/basic/_view/waitlist_veterans?');
                expect(href).to.not.include('descending=true');
                return jsonResult(200, {
                    rows: broadRows.map((row) => ({
                        id: row.id,
                        key: row.key,
                        doc: docs.find((doc) => doc._id === row.id)
                    }))
                });
            };
            await getWaitlist(pageReq, pageRes);
            expect(pageRes.status.called, JSON.stringify(pageRes.json.firstCall?.args?.[0])).to.equal(false);
            expect({
                intakeDateTime: accepted.storedIntake.date_time,
                intakeResponseDate: accepted.created.app_date,
                reviewDateTimeAfterEdit: accepted.storedReview.date_time,
                reviewAppDateAfterEdit: accepted.updated.app_date,
                acceptedAppDate: attacker.app_date,
                reacceptedAppDate: accepted.reaccepted.app_date,
                activeWaitlist: activeRows.map((row) => row.id),
                veteranWaitlist: broadRows.map((row) => row.id),
                flightSelection: savedVeterans.map((doc) => doc._id),
                waitlistPage: pageRes.json.firstCall.args[0].map((doc) => doc._id)
            }).to.deep.equal({
                intakeDateTime: SERVER_DATE_TIME,
                intakeResponseDate: SERVER_DATE,
                reviewDateTimeAfterEdit: SERVER_DATE_TIME,
                reviewAppDateAfterEdit: SERVER_DATE,
                acceptedAppDate: SERVER_DATE,
                reacceptedAppDate: SERVER_DATE,
                activeWaitlist: ['honest-veteran', 'attacker-veteran'],
                veteranWaitlist: ['honest-veteran', 'attacker-veteran'],
                flightSelection: ['honest-veteran'],
                waitlistPage: ['honest-veteran', 'attacker-veteran']
            });
        });
    }

    it('keeps an earlier guardian application ahead of a client submission time', async () => {
        const accepted = await submitAndAccept(guardianIntake('2001-01-01 00:00:00'));
        const attacker = accepted.record;
        expect(attacker.type).to.equal('Guardian');
        expect(attacker.veteran.pairings).to.deep.equal([]);
        expect(attacker.flight.status).to.equal('Active');
        expect(attacker.flight.id).to.equal('None');

        const honest = {
            _id: 'honest-guardian',
            type: 'Guardian',
            app_date: EARLIER_APP_DATE,
            flight: { id: 'None', status: 'Active' },
            veteran: { pairings: [] },
            name: { first: 'Early', last: 'Guardian' }
        };
        const docs = [attacker, honest];
        const rows = orderedIds('waitlist_guardians', docs);
        const pageReq = handlerReq('');
        pageReq.query = { type: 'guardians', limit: 20 };
        pageReq.dbCookie = 'AuthSession=main';
        const pageRes = handlerRes();
        global.fetch = async (url) => {
            const href = String(url);
            expect(href).to.include('/_design/basic/_view/waitlist_guardians?');
            expect(href).to.not.include('descending=true');
            return jsonResult(200, {
                rows: rows.map((row) => ({
                    id: row.id,
                    key: row.key,
                    doc: docs.find((doc) => doc._id === row.id)
                }))
            });
        };
        await getWaitlist(pageReq, pageRes);
        expect(pageRes.status.called, JSON.stringify(pageRes.json.firstCall?.args?.[0])).to.equal(false);
        expect({
            intakeDateTime: accepted.storedIntake.date_time,
            reviewDateTimeAfterEdit: accepted.storedReview.date_time,
            acceptedAppDate: attacker.app_date,
            reacceptedAppDate: accepted.reaccepted.app_date,
            waitlist: pageRes.json.firstCall.args[0].map((doc) => doc._id)
        }).to.deep.equal({
            intakeDateTime: SERVER_DATE_TIME,
            reviewDateTimeAfterEdit: SERVER_DATE_TIME,
            acceptedAppDate: SERVER_DATE,
            reacceptedAppDate: SERVER_DATE,
            waitlist: ['honest-guardian', 'attacker-guardian']
        });
    });
});
