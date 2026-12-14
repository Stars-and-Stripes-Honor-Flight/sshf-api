/**
 * A flight group that matches an Object.prototype name is accepted as text,
 * emitted by the waitlist views, and then used as a key on a plain object
 * while adding veterans to a flight. The lookup returns the inherited
 * property, the handler throws, and no assignment is saved. The same rows
 * fail again on the next request.
 *
 * These tests describe the fixed behavior. They fail until group membership
 * is stored without inherited properties and those names are rejected when
 * a veteran is saved.
 *
 * Run:
 *   npx mocha --experimental-modules --es-module-specifier-resolution=node --require ./scripts/mocha-restore-fetch.mjs test/flight-assignment-inherited-group.test.js
 */
import { expect } from 'chai';
import express from 'express';
import http from 'node:http';
import sinon from 'sinon';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDesignDoc } from '../scripts/design/build.mjs';
import { addVeteransToFlight } from '../routes/flight-assignments.js';
import { createVeteran, updateVeteran } from '../routes/veterans.js';
import { app } from '../index.js';
import { requirePermission } from '../utils/auth.js';
import { permissionsForRoles } from '../utils/permissions.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const design = buildDesignDoc(join(repoRoot, 'couchdb', 'design', 'basic'));

const FLIGHT_ID = 'flight-may-2026';
const FLIGHT_NAME = 'May2026';
const writer = { firstName: 'Ada', lastName: 'Lovelace' };
const manager = { firstName: 'Fran', lastName: 'Manager' };

const INHERITED_GROUP_NAMES = Object.getOwnPropertyNames(Object.prototype);

function veteranBody(group) {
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
        flight: {
            status: 'Active',
            id: 'None',
            group
        },
        vet_type: 'WWII',
        app_date: '1990-01-01'
    };
}

function veteranDoc({ id, first, last, group, appDate, vetType = 'WWII', flightId = 'None' }) {
    return {
        _id: id,
        _rev: '1-stored',
        type: 'Veteran',
        name: { first, last },
        address: veteranBody(group).address,
        vet_type: vetType,
        app_date: appDate,
        flight: {
            id: flightId,
            status: 'Active',
            group,
            history: []
        },
        guardian: { id: '' },
        metadata: {}
    };
}

/**
 * Run a design-doc map the way CouchDB does: emit is in scope, and each
 * document is passed as the argument. include_docs rows keep the source
 * document. Active-waitlist rows are returned in ascending key order.
 */
function runMap(source, docs) {
    const rows = [];
    let current = null;
    const emit = (key, value) => {
        rows.push({
            id: current._id,
            key: JSON.parse(JSON.stringify(key)),
            value: JSON.parse(JSON.stringify(value)),
            doc: current
        });
    };
    const mapFn = new Function('emit', `const map = ${source}; return map;`)(emit);
    for (const doc of docs) {
        current = doc;
        mapFn(doc);
    }
    return rows;
}

function activeWaitlistRows(docs) {
    return runMap(design.views.waitlist_veterans_active.map, docs)
        .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

function groupRows(docs) {
    return runMap(design.views.waitlist_veteran_groups.map, docs);
}

function jsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload
    };
}

function writeCalls(hits) {
    return hits.filter((hit) => hit.method === 'PUT' || hit.method === 'POST');
}

async function invokeJsonRoute({ method, path, rawBody, handler, couch }) {
    const hits = [];
    const nativeFetch = global.fetch;
    // Pass through only this server. index.js loads a developer .env for the
    // whole mocha process, and a loopback DB_URL must stay on the stub.
    let serverOrigin = '';
    global.fetch = async (url, options = {}) => {
        const href = String(url);
        if (serverOrigin && (href === serverOrigin || href.startsWith(`${serverOrigin}/`))) {
            return nativeFetch(url, options);
        }
        const methodName = options.method || 'GET';
        const hit = { url: href, method: methodName, body: options.body };
        hits.push(hit);
        return couch(hit);
    };

    const application = express();
    application.use(express.json());
    application[method](path, (req, res, next) => {
        req.user = writer;
        req.dbCookie = 'session-cookie';
        Promise.resolve(handler(req, res)).catch(next);
    });

    const server = http.createServer(application);
    try {
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        serverOrigin = `http://127.0.0.1:${port}`;
        const response = await nativeFetch(`${serverOrigin}${path.replace(':id', 'vet-1')}`, {
            method: method.toUpperCase(),
            headers: { 'content-type': 'application/json' },
            body: rawBody
        });
        const body = await response.json();
        return { status: response.status, body, hits };
    } finally {
        global.fetch = nativeFetch;
        await new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
        });
    }
}

function couchForUpdate(currentDoc) {
    return (hit) => {
        if (hit.method === 'GET') {
            return jsonResponse(structuredClone(currentDoc));
        }
        return jsonResponse({ id: currentDoc._id, rev: '2-new' });
    };
}

function couchForCreate() {
    return () => jsonResponse({ id: 'vet-new', rev: '1-new' }, 201);
}

function flightDocument() {
    return {
        _id: FLIGHT_ID,
        _rev: '1-flight',
        type: 'Flight',
        name: FLIGHT_NAME,
        capacity: 50,
        flight_date: '2026-05-01',
        completed: false
    };
}

function responseDouble() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
}

/**
 * Drive addVeteransToFlight against the rows the real views emit.
 * CouchDB is the only stand-in: each view row is produced by the design
 * map, and each PUT body is the document the handler saved.
 */
async function assignVeterans({ selectedDocs, allDocs, veteranCount }) {
    const selected = activeWaitlistRows(selectedDocs).slice(0, veteranCount);
    const groups = groupRows(allDocs);
    const puts = [];
    const urls = [];

    global.fetch = async (url, options = {}) => {
        const href = String(url);
        const methodName = options.method || 'GET';
        urls.push(href);
        if (methodName === 'PUT') {
            puts.push(JSON.parse(options.body));
            const saved = JSON.parse(options.body);
            return jsonResponse({ ok: true, id: saved._id, rev: '2-saved' });
        }
        if (href.includes('waitlist_veterans_active')) {
            return jsonResponse({ rows: selected });
        }
        if (href.includes('waitlist_veteran_groups')) {
            return jsonResponse({ rows: groups });
        }
        if (href.includes(FLIGHT_ID)) {
            return jsonResponse(flightDocument());
        }
        throw new Error(`Unexpected database request ${methodName} ${href}`);
    };

    const req = {
        params: { id: FLIGHT_ID },
        body: { veteranCount },
        user: manager,
        dbCookie: 'session-cookie'
    };
    const res = responseDouble();
    await addVeteransToFlight(req, res);
    return { status: res.statusCode, body: res.body, puts, urls, selected, groups };
}

function savedIds(puts) {
    return puts.map((doc) => doc._id);
}

function routeLayer(method, path) {
    for (const layer of app._router.stack) {
        if (!layer.route || layer.route.path !== path) {
            continue;
        }
        if (layer.route.methods[method.toLowerCase()]) {
            return layer.route;
        }
    }
    return null;
}

describe('inherited flight group names', () => {
    before(() => {
        expect(INHERITED_GROUP_NAMES).to.include.members([
            'toString',
            'constructor',
            '__proto__',
            'valueOf',
            'hasOwnProperty'
        ]);
    });

    describe('veteran save', () => {
        for (const group of INHERITED_GROUP_NAMES) {
            it(`rejects flight group ${group} on create before writing`, async () => {
                const result = await invokeJsonRoute({
                    method: 'post',
                    path: '/veterans',
                    rawBody: JSON.stringify(veteranBody(group)),
                    handler: createVeteran,
                    couch: couchForCreate()
                });

                expect(writeCalls(result.hits), group).to.deep.equal([]);
                expect(result.status, group).to.equal(400);
                expect(result.body.error, group).to.include('Validation failed');
                expect(result.body.error, group).to.match(/group/i);
            });

            it(`rejects flight group ${group} on update before writing`, async () => {
                const current = veteranDoc({
                    id: 'vet-1',
                    first: 'John',
                    last: 'Smith',
                    group: 'Family 1',
                    appDate: '1990-01-01'
                });
                const result = await invokeJsonRoute({
                    method: 'put',
                    path: '/veterans/:id',
                    rawBody: JSON.stringify(veteranBody(group)),
                    handler: updateVeteran,
                    couch: couchForUpdate(current)
                });

                expect(writeCalls(result.hits), group).to.deep.equal([]);
                expect(result.status, group).to.equal(400);
                expect(result.body.error, group).to.include('Validation failed');
                expect(result.body.error, group).to.match(/group/i);
            });
        }

        it('rejects a trimmed inherited flight group on create and update before writing', async () => {
            const created = await invokeJsonRoute({
                method: 'post',
                path: '/veterans',
                rawBody: JSON.stringify(veteranBody(' toString ')),
                handler: createVeteran,
                couch: couchForCreate()
            });
            expect(writeCalls(created.hits)).to.deep.equal([]);
            expect(created.status).to.equal(400);
            expect(created.body.error).to.match(/group/i);

            const current = veteranDoc({
                id: 'vet-1',
                first: 'John',
                last: 'Smith',
                group: 'Family 1',
                appDate: '1990-01-01'
            });
            const updated = await invokeJsonRoute({
                method: 'put',
                path: '/veterans/:id',
                rawBody: JSON.stringify(veteranBody(' constructor ')),
                handler: updateVeteran,
                couch: couchForUpdate(current)
            });
            expect(writeCalls(updated.hits)).to.deep.equal([]);
            expect(updated.status).to.equal(400);
            expect(updated.body.error).to.match(/group/i);
        });

        it('still stores an ordinary flight group on create and update', async () => {
            const created = await invokeJsonRoute({
                method: 'post',
                path: '/veterans',
                rawBody: JSON.stringify(veteranBody('Family 1')),
                handler: createVeteran,
                couch: couchForCreate()
            });
            expect(created.status).to.equal(201);
            expect(writeCalls(created.hits)).to.have.length(1);
            expect(JSON.parse(writeCalls(created.hits)[0].body).flight.group).to.equal('Family 1');

            const current = veteranDoc({
                id: 'vet-1',
                first: 'John',
                last: 'Smith',
                group: '',
                appDate: '1990-01-01'
            });
            const updated = await invokeJsonRoute({
                method: 'put',
                path: '/veterans/:id',
                rawBody: JSON.stringify(veteranBody('Family 1')),
                handler: updateVeteran,
                couch: couchForUpdate(current)
            });
            expect(updated.status).to.equal(200);
            expect(writeCalls(updated.hits)).to.have.length(1);
            expect(JSON.parse(writeCalls(updated.hits)[0].body).flight.group).to.equal('Family 1');
        });
    });

    describe('addVeteransToFlight', () => {
        beforeEach(() => {
            sinon.stub(console, 'error');
        });

        for (const group of INHERITED_GROUP_NAMES) {
            it(`assigns the waitlist, including a later veteran and a group mate, when the first group is ${group}`, async () => {
                const first = veteranDoc({
                    id: 'vet-first',
                    first: 'John',
                    last: 'Smith',
                    group,
                    appDate: '1990-01-01'
                });
                const later = veteranDoc({
                    id: 'vet-later',
                    first: 'Mary',
                    last: 'Jones',
                    group: '',
                    appDate: '1991-06-01'
                });
                const mate = veteranDoc({
                    id: 'vet-mate',
                    first: 'Robert',
                    last: 'Smith',
                    group,
                    appDate: '1992-03-01'
                });
                const docs = [later, mate, first];

                for (let attempt = 1; attempt <= 2; attempt += 1) {
                    const result = await assignVeterans({
                        selectedDocs: docs,
                        allDocs: docs,
                        veteranCount: 2
                    });

                    expect(result.selected.map((row) => row.id), `attempt ${attempt}`).to.deep.equal([
                        'vet-first',
                        'vet-later'
                    ]);
                    expect(result.selected[0].value, `attempt ${attempt}`).to.equal(group);
                    expect(result.selected[0].key < result.selected[1].key, `attempt ${attempt}`).to.equal(true);
                    expect(result.urls.some((url) => url.includes('waitlist_veterans_active') && url.includes('limit=2')), `attempt ${attempt}`).to.equal(true);

                    expect(result.status, `attempt ${attempt}`).to.equal(200);
                    expect(result.body.errors, `attempt ${attempt}`).to.deep.equal([]);
                    expect(result.body.failed, `attempt ${attempt}`).to.deep.equal([]);
                    expect(result.body.saved.veterans, `attempt ${attempt}`).to.have.members([
                        'vet-first',
                        'vet-later',
                        'vet-mate'
                    ]);
                    expect(savedIds(result.puts), `attempt ${attempt}`).to.have.members([
                        'vet-first',
                        'vet-later',
                        'vet-mate'
                    ]);
                    for (const doc of result.puts) {
                        expect(doc.flight.id, `${doc._id} attempt ${attempt}`).to.equal(FLIGHT_NAME);
                        if (doc._id === 'vet-later') {
                            expect(doc.flight.group, `attempt ${attempt}`).to.equal('');
                        } else {
                            expect(doc.flight.group, `${doc._id} attempt ${attempt}`).to.equal(group);
                        }
                    }
                }

                expect(Object.prototype.push).to.equal(undefined);
                expect(typeof ({}).toString).to.equal('function');
            });

            it(`assigns a normal group when the group view also contains ${group}`, async () => {
                const selected = veteranDoc({
                    id: 'vet-smith',
                    first: 'Ann',
                    last: 'Smith',
                    group: 'Smith',
                    appDate: '1990-01-01'
                });
                const mate = veteranDoc({
                    id: 'vet-smith-mate',
                    first: 'Paul',
                    last: 'Smith',
                    group: 'Smith',
                    appDate: '1994-01-01'
                });
                const alreadyBooked = veteranDoc({
                    id: 'vet-booked',
                    first: 'Eve',
                    last: 'Adams',
                    group,
                    appDate: '1980-01-01',
                    flightId: 'EarlierFlight'
                });
                const docs = [selected, mate, alreadyBooked];
                const result = await assignVeterans({
                    selectedDocs: [selected, mate],
                    allDocs: docs,
                    veteranCount: 1
                });

                expect(result.selected.map((row) => row.id)).to.deep.equal(['vet-smith']);
                expect(activeWaitlistRows(docs).map((row) => row.id)).to.not.include('vet-booked');
                expect(result.groups.map((row) => row.key)).to.include(group);
                expect(result.urls.some((url) => url.includes('waitlist_veteran_groups'))).to.equal(true);

                expect(result.status).to.equal(200);
                expect(result.body.errors).to.deep.equal([]);
                expect(result.body.saved.veterans).to.have.members(['vet-smith', 'vet-smith-mate']);
                expect(savedIds(result.puts)).to.have.members(['vet-smith', 'vet-smith-mate']);
                expect(savedIds(result.puts)).to.not.include('vet-booked');
                for (const doc of result.puts) {
                    expect(doc.flight.id).to.equal(FLIGHT_NAME);
                    expect(doc.flight.group).to.equal('Smith');
                }
            });
        }

        it('still assigns an ordinary group and its mate', async () => {
            const selected = veteranDoc({
                id: 'vet-smith',
                first: 'Ann',
                last: 'Smith',
                group: 'Family 1',
                appDate: '1990-01-01'
            });
            const mate = veteranDoc({
                id: 'vet-smith-mate',
                first: 'Paul',
                last: 'Smith',
                group: 'Family 1',
                appDate: '1994-01-01'
            });
            const result = await assignVeterans({
                selectedDocs: [selected, mate],
                allDocs: [selected, mate],
                veteranCount: 1
            });

            expect(result.status).to.equal(200);
            expect(result.body.errors).to.deep.equal([]);
            expect(result.body.saved.veterans).to.have.members(['vet-smith', 'vet-smith-mate']);
            expect(savedIds(result.puts)).to.have.members(['vet-smith', 'vet-smith-mate']);
        });
    });

    describe('who can plant the group', () => {
        const roleEnv = {
            AUTHZ_ROLE_READ_GROUPS: 'read-group@example.com',
            AUTHZ_ROLE_WRITE_GROUPS: 'write-group@example.com',
            AUTHZ_ROLE_FULL_GROUPS: 'full-group@example.com',
            AUTHZ_ROLE_MEDICAL_GROUPS: 'medical-group@example.com',
            AUTHZ_ROLE_REVIEW_GROUPS: 'review-group@example.com'
        };
        const previous = {};

        beforeEach(() => {
            for (const key of Object.keys(roleEnv)) {
                previous[key] = process.env[key];
                process.env[key] = roleEnv[key];
            }
            previous.K_SERVICE = process.env.K_SERVICE;
            delete process.env.K_SERVICE;
            previous.AUTHZ_DEV_OVERRIDE_ROLES = process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
        });

        afterEach(() => {
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = value;
                }
            }
        });

        it('lets a records writer update a veteran and refuses them flight assignment', () => {
            const permissions = permissionsForRoles(['WRITE']);
            const user = { permissions };
            expect(permissions).to.include('records:write');
            expect(permissions).to.not.include('flights:manage');

            const veteranRoute = routeLayer('PUT', '/veterans/:id');
            const assignmentRoute = routeLayer('POST', '/flights/:id/assignments');
            expect(veteranRoute.stack[1].handle.requiredPermissions).to.deep.equal(['records:write']);
            expect(assignmentRoute.stack[1].handle.requiredPermissions).to.deep.equal(['flights:manage']);

            let veteranNext = false;
            const veteranRes = responseDouble();
            veteranRes.statusCode = null;
            requirePermission('records:write')( { user }, veteranRes, () => {
                veteranNext = true;
            });
            expect(veteranNext).to.equal(true);

            let assignmentNext = false;
            const assignmentRes = responseDouble();
            assignmentRes.statusCode = null;
            requirePermission('flights:manage')({ user }, assignmentRes, () => {
                assignmentNext = true;
            });
            expect(assignmentNext).to.equal(false);
            expect(assignmentRes.statusCode).to.equal(403);
            expect(assignmentRes.body.requiredPermission).to.equal('flights:manage');
        });
    });
});
