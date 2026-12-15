/**
 * Client-supplied history on person create must not become the staff actor
 * shown on the record or on recent activity.
 *
 * These tests fail while create stores request history and the call, flight,
 * and pairing views take the actor from the text after "by:". They pass once
 * create starts those arrays empty (or appends only lines for the
 * authenticated user) and a later update still drops client history.
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import sinon from 'sinon';
import { createDocument, updateDocument } from '../routes/docs.js';
import { createGuardian, retrieveGuardian, updateGuardian } from '../routes/guardians.js';
import { getRecentActivity } from '../routes/recent-activity.js';
import { createVeteran, retrieveVeteran, updateVeteran } from '../routes/veterans.js';

const ACTOR = 'Writer User';
const FORGED_ACTOR = 'Quinn Otherstaff';
const CLIENT_MARKER = 'FORGED-CHANGE-MARKER';
const HISTORY_STAMP = '2026-01-15T12:00:07Z';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEW_FILES = {
    call: join(root, 'couchdb/design/basic/views/admin_recent_call_changes/map.js'),
    flight: join(root, 'couchdb/design/basic/views/admin_recent_flight_changes/map.js'),
    pairing: join(root, 'couchdb/design/basic/views/admin_recent_pairing_changes/map.js')
};

function jsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function historyEntry(change, id = HISTORY_STAMP) {
    return { id, change };
}

function forgedChange(detail) {
    return `${CLIENT_MARKER} ${detail} by: ${FORGED_ACTOR}`;
}

function veteranBody(extra = {}) {
    return {
        type: 'Veteran',
        name: { first: 'John', last: 'Smith' },
        address: {
            street: '123 Main St',
            city: 'Springfield',
            state: 'IL',
            zip: '62701',
            county: 'Sangamon',
            phone_day: '217-555-1234'
        },
        app_date: '2026-01-02',
        call: {
            history: [
                historyEntry('earlier note without an actor', '2026-01-15T12:00:01Z'),
                historyEntry(forgedChange('changed assigned caller from:  to: Pat'))
            ]
        },
        flight: {
            id: 'None',
            status: 'Active',
            bus: 'None',
            history: [historyEntry(forgedChange('changed flight from: None to: SSHF-May'))]
        },
        guardian: {
            history: [historyEntry(forgedChange('paired to: Jane Doe'))]
        },
        ...extra
    };
}

function guardianBody(extra = {}) {
    return {
        type: 'Guardian',
        name: { first: 'Jane', last: 'Doe' },
        address: {
            street: '456 Oak St',
            city: 'Springfield',
            state: 'IL',
            zip: '62701',
            county: 'Sangamon',
            phone_day: '217-555-5678'
        },
        app_date: '2026-01-03',
        call: {
            history: [historyEntry(forgedChange('changed assigned caller from:  to: Pat'))]
        },
        flight: {
            id: 'None',
            status: 'Active',
            bus: 'None',
            history: [historyEntry(forgedChange('changed flight from: None to: SSHF-May'))]
        },
        veteran: {
            history: [historyEntry(forgedChange('paired to: John Smith'))],
            pairings: []
        },
        ...extra
    };
}

function requestFor(body) {
    return {
        params: { id: 'person-1' },
        body,
        query: {},
        user: { firstName: 'Writer', lastName: 'User' },
        dbCookie: 'auth-cookie'
    };
}

function responseStub() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

/**
 * Couch stand-in for one document. The posted JSON is what create persists.
 * Couch assigns _id and _rev; those are added the way a successful write does.
 */
function installDocumentStore(id = 'person-1') {
    const store = { doc: null, posted: null, put: null };
    global.fetch = sinon.stub().callsFake(async (_url, options = {}) => {
        const method = options.method || 'GET';
        if (method === 'POST') {
            store.posted = JSON.parse(options.body);
            store.doc = { ...store.posted, _id: id, _rev: '1-abc' };
            return jsonResponse(201, { ok: true, id, rev: '1-abc' });
        }
        if (method === 'PUT') {
            store.put = JSON.parse(options.body);
            store.doc = { ...store.put, _id: store.put._id || id, _rev: '2-def' };
            return jsonResponse(200, { ok: true, id: store.doc._id, rev: '2-def' });
        }
        return jsonResponse(200, store.doc);
    });
    return store;
}

function historyLists(doc, owners) {
    const lists = [];
    for (const owner of owners) {
        const history = doc?.[owner]?.history;
        lists.push({ owner, history: Array.isArray(history) ? history : [] });
    }
    return lists;
}

function assertStoredHistoryIsServerOwned(doc, owners) {
    expect(doc, 'create must persist a document').to.be.an('object');
    for (const { owner, history } of historyLists(doc, owners)) {
        for (const entry of history) {
            const change = typeof entry?.change === 'string' ? entry.change : JSON.stringify(entry);
            expect(change, `${owner}.history`).to.not.include(CLIENT_MARKER);
            expect(change, `${owner}.history`).to.not.include(FORGED_ACTOR);
            const byLoc = change.lastIndexOf('by:');
            if (byLoc > 1) {
                expect(change.slice(byLoc + 4).trim(), `${owner}.history actor`).to.equal(ACTOR);
            }
        }
    }
}

/**
 * Run a shipped CouchDB map function. emit is the only Couch built-in the
 * views use; the function source is loaded from the design document.
 */
function runView(mapPath, doc) {
    const source = readFileSync(mapPath, 'utf8');
    const emitted = [];
    const context = createContext({
        emit(key, value) {
            emitted.push({
                id: doc._id,
                key,
                value
            });
        }
    });
    const map = runInContext(`(${source})`, context);
    map(doc);
    return emitted;
}

function assertFeedOmitsForgedActor(rows) {
    for (const row of rows) {
        const recby = String(row.value?.recby ?? row.recby ?? '');
        const change = String(row.value?.change ?? row.change ?? '');
        expect(recby, 'recent activity actor').to.not.include(FORGED_ACTOR);
        expect(change, 'recent activity change').to.not.include(CLIENT_MARKER);
        expect(change, 'recent activity change').to.not.include(FORGED_ACTOR);
        if (recby.trim() !== '') {
            expect(recby.trim(), 'recent activity actor').to.equal(ACTOR);
        }
    }
}

async function recentActivity(type, rows) {
    const req = {
        query: { type, offset: 0, limit: 20 },
        dbCookie: 'auth-cookie'
    };
    const res = responseStub();
    global.fetch = sinon.stub().resolves(jsonResponse(200, {
        total_rows: rows.length,
        offset: 0,
        rows
    }));
    await getRecentActivity(req, res);
    expect(res.json.calledOnce, `GET /recent-activity?type=${type}`).to.equal(true);
    const url = global.fetch.firstCall.args[0];
    expect(url).to.include(`/_design/basic/_view/admin_recent_${type}_changes`);
    return res.json.firstCall.args[0].rows;
}

async function assertCreateFeed(store) {
    const saved = { ...store.posted, _id: store.doc._id };
    for (const type of Object.keys(VIEW_FILES)) {
        const rows = runView(VIEW_FILES[type], saved);
        assertFeedOmitsForgedActor(rows);
        const activity = await recentActivity(type, rows);
        assertFeedOmitsForgedActor(activity);
    }
}

describe('forged staff actor in person create history', () => {
    afterEach(() => {
        sinon.restore();
    });

    describe('POST /veterans', () => {
        it('does not persist client call, flight, or guardian history lines', async () => {
            const store = installDocumentStore();
            const req = requestFor(veteranBody());
            const res = responseStub();

            await createVeteran(req, res);

            expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
            assertStoredHistoryIsServerOwned(store.posted, ['call', 'flight', 'guardian']);
            assertStoredHistoryIsServerOwned(res.json.firstCall.args[0], ['call', 'flight', 'guardian']);
        });

        it('does not show the client actor on call, flight, or pairing recent activity', async () => {
            const store = installDocumentStore();
            const res = responseStub();
            await createVeteran(requestFor(veteranBody()), res);
            expect(res.status.calledWith(201)).to.equal(true);

            await assertCreateFeed(store);
        });

        it('drops the client lines on GET and on a later PUT that appends the signed-in user', async () => {
            const store = installDocumentStore();
            const created = responseStub();
            await createVeteran(requestFor(veteranBody()), created);
            expect(created.status.calledWith(201)).to.equal(true);

            const retrieved = responseStub();
            await retrieveVeteran(requestFor({}), retrieved);
            expect(retrieved.json.calledOnce).to.equal(true);
            assertStoredHistoryIsServerOwned(retrieved.json.firstCall.args[0], ['call', 'flight', 'guardian']);

            const replacement = forgedChange('changed assigned caller from:  to: Pat by a second write');
            const putBody = veteranBody({
                call: {
                    assigned_to: 'Casey Caller',
                    history: [historyEntry(replacement, '2026-01-15T13:00:00Z')]
                }
            });
            const updated = responseStub();
            await updateVeteran(requestFor(putBody), updated);

            expect(updated.status.called, JSON.stringify(updated.json.firstCall?.args?.[0])).to.equal(false);
            assertStoredHistoryIsServerOwned(store.put, ['call', 'flight', 'guardian']);
            assertStoredHistoryIsServerOwned(updated.json.firstCall.args[0], ['call', 'flight', 'guardian']);
            const callChanges = store.put.call.history.map((entry) => entry.change);
            expect(callChanges.some((change) => change.includes('assigned caller') && change.includes(`by: ${ACTOR}`))).to.equal(true);
        });
    });

    describe('POST /guardians', () => {
        it('does not persist client call, flight, or veteran history lines', async () => {
            const store = installDocumentStore();
            const res = responseStub();

            await createGuardian(requestFor(guardianBody()), res);

            expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
            assertStoredHistoryIsServerOwned(store.posted, ['call', 'flight', 'veteran']);
            assertStoredHistoryIsServerOwned(res.json.firstCall.args[0], ['call', 'flight', 'veteran']);
        });

        it('does not show the client actor on call, flight, or pairing recent activity', async () => {
            const store = installDocumentStore();
            const res = responseStub();
            await createGuardian(requestFor(guardianBody()), res);
            expect(res.status.calledWith(201)).to.equal(true);

            await assertCreateFeed(store);
        });

        it('drops the client lines on GET and on a later PUT that appends the signed-in user', async () => {
            const store = installDocumentStore();
            const created = responseStub();
            await createGuardian(requestFor(guardianBody()), created);
            expect(created.status.calledWith(201)).to.equal(true);

            const retrieved = responseStub();
            await retrieveGuardian(requestFor({}), retrieved);
            assertStoredHistoryIsServerOwned(retrieved.json.firstCall.args[0], ['call', 'flight', 'veteran']);

            const putBody = guardianBody({
                call: {
                    assigned_to: 'Casey Caller',
                    history: [historyEntry(forgedChange('second guardian write'), '2026-01-15T13:00:00Z')]
                }
            });
            const updated = responseStub();
            await updateGuardian(requestFor(putBody), updated);

            expect(updated.status.called, JSON.stringify(updated.json.firstCall?.args?.[0])).to.equal(false);
            assertStoredHistoryIsServerOwned(store.put, ['call', 'flight', 'veteran']);
            const callChanges = store.put.call.history.map((entry) => entry.change);
            expect(callChanges.some((change) => change.includes('assigned caller') && change.includes(`by: ${ACTOR}`))).to.equal(true);
        });
    });

    describe('POST /docs', () => {
        it('does not persist client history when creating a veteran document', async () => {
            const store = installDocumentStore('veteran-doc-1');
            const res = responseStub();
            const body = veteranBody({ _id: 'veteran-doc-1' });

            await createDocument(requestFor(body), res);

            expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
            assertStoredHistoryIsServerOwned(store.posted, ['call', 'flight', 'guardian']);
        });

        it('does not persist client history when creating a guardian document', async () => {
            const store = installDocumentStore('guardian-doc-1');
            const res = responseStub();

            await createDocument(requestFor(guardianBody({ _id: 'guardian-doc-1' })), res);

            expect(res.status.calledWith(201), JSON.stringify(res.json.firstCall?.args?.[0])).to.equal(true);
            assertStoredHistoryIsServerOwned(store.posted, ['call', 'flight', 'veteran']);
        });

        it('does not keep client veteran history across a later PUT /docs/:id', async () => {
            const store = installDocumentStore('veteran-doc-1');
            const created = responseStub();
            await createDocument(requestFor(veteranBody({ _id: 'veteran-doc-1' })), created);
            expect(created.status.calledWith(201)).to.equal(true);

            const putBody = veteranBody({
                _id: 'veteran-doc-1',
                call: {
                    assigned_to: 'Casey Caller',
                    history: [historyEntry(forgedChange('docs update'), '2026-01-15T13:00:00Z')]
                }
            });
            const updated = responseStub();
            await updateDocument({ ...requestFor(putBody), params: { id: 'veteran-doc-1' } }, updated);

            expect(updated.status.called, JSON.stringify(updated.json.firstCall?.args?.[0])).to.equal(false);
            assertStoredHistoryIsServerOwned(store.put, ['call', 'flight', 'guardian']);
            const callChanges = store.put.call.history.map((entry) => entry.change);
            expect(callChanges.some((change) => change.includes(`by: ${ACTOR}`))).to.equal(true);
        });
    });
});
