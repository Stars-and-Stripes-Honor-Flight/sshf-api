/**
 * Client creation metadata must not become the stored creator.
 *
 * These tests fail while POST /veterans, POST /guardians, and POST /flights
 * keep metadata.created_at and metadata.created_by from the request whenever
 * created_at is already set. They pass once every create stamps both fields
 * from the server clock and the authenticated user before save. A later edit
 * must keep that server creator, including when the update body names someone else.
 */
import { readFileSync } from 'node:fs';
import { expect } from 'chai';
import sinon from 'sinon';
import { createVeteran, retrieveVeteran, updateVeteran } from '../routes/veterans.js';
import { createGuardian, retrieveGuardian, updateGuardian } from '../routes/guardians.js';
import { createFlight, retrieveFlight, updateFlight } from '../routes/flights.js';
import { getRecentActivity } from '../routes/recent-activity.js';

const ADDITIONS_MAP_SOURCE = readFileSync(
    new URL('../couchdb/design/basic/views/admin_recent_additions/map.js', import.meta.url),
    'utf8'
);

const ACTOR = { firstName: 'Casey', lastName: 'Writer' };
const ACTOR_NAME = 'Casey Writer';
const FORGED_CREATOR = 'Pat Victim';
const FORGED_CREATED_AT = '1999-01-01T00:00:00Z';
const LATER_FORGED_CREATOR = 'Sam Forger';
const LATER_FORGED_CREATED_AT = '1980-05-05T00:00:00Z';
const SERVER_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const VETERAN_BODY = {
    type: 'Veteran',
    name: { first: 'John', last: 'Smith' },
    address: {
        street: '123 Main St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        county: 'Sangamon',
        phone_day: '217-555-1234'
    }
};

const GUARDIAN_BODY = {
    type: 'Guardian',
    name: { first: 'Jane', last: 'Doe' },
    address: {
        street: '456 Oak St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        county: 'Sangamon',
        phone_day: '217-555-5678'
    }
};

const FLIGHT_BODY = {
    type: 'Flight',
    name: 'SSHF-Nov2011',
    flight_date: '2011-11-05',
    capacity: 448,
    completed: true
};

function secondStamp(date = new Date()) {
    return date.toISOString().split('.')[0] + 'Z';
}

function forgedMetadata(createdAt = FORGED_CREATED_AT, createdBy = FORGED_CREATOR) {
    return {
        created_at: createdAt,
        created_by: createdBy,
        updated_at: createdAt,
        updated_by: createdBy
    };
}

function expectServerCreation(metadata, windowStart, windowEnd) {
    expect(metadata.created_by).to.equal(ACTOR_NAME);
    expect(metadata.updated_by).to.equal(ACTOR_NAME);
    expect(metadata.created_at).to.match(SERVER_STAMP);
    expect(metadata.updated_at).to.equal(metadata.created_at);
    expect(metadata.created_at >= windowStart && metadata.created_at <= windowEnd).to.equal(true);
    expect(metadata.created_at).to.not.equal(FORGED_CREATED_AT);
    expect(metadata.created_by).to.not.equal(FORGED_CREATOR);
}

/**
 * Run the shipped additions map. CouchDB calls this function and returns each
 * emit as a view row; emit here records that same key and value.
 */
function additionsRows(doc) {
    const rows = [];
    const emit = (key, value) => {
        rows.push({ id: doc._id, key, value });
    };
    const previousEmit = globalThis.emit;
    globalThis.emit = emit;
    try {
        const map = new Function(`return (${ADDITIONS_MAP_SOURCE});`)();
        map(doc);
    } finally {
        if (previousEmit === undefined) {
            delete globalThis.emit;
        } else {
            globalThis.emit = previousEmit;
        }
    }
    return rows;
}

function jsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

/**
 * CouchDB stand-in for one document. The stored body is the JSON the route
 * wrote, plus the id and revision CouchDB assigns on create.
 */
function documentStore(id) {
    let stored = null;
    global.fetch = sinon.stub().callsFake(async (_url, options = {}) => {
        const method = options.method || 'GET';
        if (method === 'POST') {
            const written = JSON.parse(options.body);
            stored = { ...written, _id: id, _rev: '1-create' };
            return jsonResponse(201, { id, rev: '1-create', ok: true });
        }
        if (method === 'PUT') {
            const written = JSON.parse(options.body);
            stored = { ...written, _id: id, _rev: '2-update' };
            return jsonResponse(200, { id, rev: '2-update', ok: true });
        }
        if (!stored) {
            return jsonResponse(404, { error: 'not_found', reason: 'missing' });
        }
        return jsonResponse(200, stored);
    });
    return {
        read() {
            return stored;
        }
    };
}

function request(body) {
    return {
        params: { id: 'record-1' },
        body,
        query: {},
        user: { ...ACTOR },
        dbCookie: 'session-cookie'
    };
}

function response() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

describe('creation metadata attribution', () => {
    afterEach(() => {
        sinon.restore();
    });

    async function createRecord(create, body, id) {
        const store = documentStore(id);
        const req = request({
            ...body,
            metadata: forgedMetadata()
        });
        const res = response();
        const windowStart = secondStamp();
        await create(req, res);
        const windowEnd = secondStamp();
        expect(res.status.calledWith(201)).to.equal(true);
        const created = res.json.firstCall.args[0];
        expectServerCreation(created.metadata, windowStart, windowEnd);
        expectServerCreation(store.read().metadata, windowStart, windowEnd);
        return { store, created, windowStart, windowEnd };
    }

    it('POST /veterans stamps the signed-in user and the additions feed repeats that creator', async () => {
        const { store, created } = await createRecord(createVeteran, VETERAN_BODY, 'veteran-1');

        const rows = additionsRows(store.read());
        expect(rows).to.have.length(1);
        expect(rows[0].value.recby).to.equal(ACTOR_NAME);
        expect(rows[0].value.recdate).to.equal(created.metadata.created_at);
        expect(rows[0].key).to.equal(created.metadata.created_at);

        const activityReq = request({});
        activityReq.query = { type: 'added', offset: 0, limit: 20 };
        const activityRes = response();
        global.fetch = sinon.stub().resolves(jsonResponse(200, { rows }));
        await getRecentActivity(activityReq, activityRes);

        const url = global.fetch.firstCall.args[0];
        expect(url).to.include('/_design/basic/_view/admin_recent_additions');
        const feed = activityRes.json.firstCall.args[0].rows;
        expect(feed).to.have.length(1);
        expect(feed[0].recby).to.equal(ACTOR_NAME);
        expect(feed[0].recdate).to.equal(created.metadata.created_at);
        expect(feed[0].id).to.equal('veteran-1');
        expect(feed[0].name).to.equal('John Smith');
    });

    it('POST /guardians stamps the signed-in user and the additions feed repeats that creator', async () => {
        const { store, created } = await createRecord(createGuardian, GUARDIAN_BODY, 'guardian-1');

        const rows = additionsRows(store.read());
        expect(rows).to.have.length(1);
        expect(rows[0].value.recby).to.equal(ACTOR_NAME);
        expect(rows[0].value.recdate).to.equal(created.metadata.created_at);

        const activityReq = request({});
        activityReq.query = { type: 'added' };
        const activityRes = response();
        global.fetch = sinon.stub().resolves(jsonResponse(200, { rows }));
        await getRecentActivity(activityReq, activityRes);

        const feed = activityRes.json.firstCall.args[0].rows;
        expect(feed[0].recby).to.equal(ACTOR_NAME);
        expect(feed[0].recby).to.not.equal(FORGED_CREATOR);
        expect(feed[0].type).to.equal('Guardian');
        expect(feed[0].name).to.equal('Jane Doe');
    });

    it('POST /flights stamps the signed-in user even when the body includes a creator and a creation time', async () => {
        const { created } = await createRecord(createFlight, FLIGHT_BODY, 'flight-1');
        expect(created.completed).to.equal(false);
        expect(created.metadata.created_by).to.equal(ACTOR_NAME);
    });

    it('POST /veterans replaces a numeric client created_at instead of keeping the supplied creator', async () => {
        const store = documentStore('veteran-number');
        const req = request({
            ...VETERAN_BODY,
            metadata: forgedMetadata(19990101, FORGED_CREATOR)
        });
        const res = response();
        const windowStart = secondStamp();
        await createVeteran(req, res);
        const windowEnd = secondStamp();

        expect(res.status.calledWith(201)).to.equal(true);
        expectServerCreation(res.json.firstCall.args[0].metadata, windowStart, windowEnd);
        expect(store.read().metadata.created_at).to.not.equal(19990101);
        expect(store.read().metadata.created_by).to.equal(ACTOR_NAME);
    });

    async function editKeepsServerCreator(create, retrieve, update, body, id, mutate) {
        const { store, created } = await createRecord(create, body, id);
        const serverCreatedAt = created.metadata.created_at;

        const getReq = request({});
        getReq.params.id = id;
        const getRes = response();
        await retrieve(getReq, getRes);
        const loaded = getRes.json.firstCall.args[0];
        expect(loaded.metadata.created_by).to.equal(ACTOR_NAME);
        expect(loaded.metadata.created_at).to.equal(serverCreatedAt);

        const putReq = request(mutate(loaded));
        putReq.params.id = id;
        putReq.body.metadata = forgedMetadata(LATER_FORGED_CREATED_AT, LATER_FORGED_CREATOR);
        const putRes = response();
        await update(putReq, putRes);

        const updated = putRes.json.firstCall.args[0];
        expect(updated.metadata.created_by).to.equal(ACTOR_NAME);
        expect(updated.metadata.created_at).to.equal(serverCreatedAt);
        expect(updated.metadata.updated_by).to.equal(ACTOR_NAME);
        expect(updated.metadata.created_by).to.not.equal(LATER_FORGED_CREATOR);
        expect(store.read().metadata.created_by).to.equal(ACTOR_NAME);
        expect(store.read().metadata.created_at).to.equal(serverCreatedAt);
    }

    it('GET and PUT /veterans/:id keep the server creator from create', async () => {
        await editKeepsServerCreator(
            createVeteran,
            retrieveVeteran,
            updateVeteran,
            VETERAN_BODY,
            'veteran-1',
            (loaded) => ({
                ...loaded,
                address: { ...loaded.address, city: 'Madison' }
            })
        );
    });

    it('GET and PUT /guardians/:id keep the server creator from create', async () => {
        await editKeepsServerCreator(
            createGuardian,
            retrieveGuardian,
            updateGuardian,
            GUARDIAN_BODY,
            'guardian-1',
            (loaded) => ({
                ...loaded,
                address: { ...loaded.address, city: 'Madison' }
            })
        );
    });

    it('GET and PUT /flights/:id keep the server creator from create', async () => {
        await editKeepsServerCreator(
            createFlight,
            retrieveFlight,
            updateFlight,
            FLIGHT_BODY,
            'flight-1',
            (loaded) => ({
                ...loaded,
                capacity: 400
            })
        );
    });
});
