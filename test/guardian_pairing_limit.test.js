/**
 * Spec for the guardian save pairing ceiling.
 *
 * PUT /guardians/:id compares veteran.pairings with the stored list and, for
 * every added or removed id, reads that veteran and writes a new guardian
 * pointer. Guardian.validate() only requires each entry to have an id and a
 * name. addVeteransToFlight already rejects veteranCount above 100
 * (routes/flight-assignments.js). One guardian save must reject when the
 * number of distinct pairing adds plus distinct pairing removals is greater
 * than that same ceiling, and it must do so before any veteran read or write
 * and before the guardian document itself is saved.
 *
 * The handler builds the add and remove lists with a filter, then loops once
 * per remaining entry. Repeated ids are not collapsed, so each copy performs
 * another veteran read and write. The ceiling counts those entries. A save
 * that does not add or remove anyone is not a pairing sync, even when the
 * stored list is longer than the ceiling.
 *
 * createGuardian persists the submitted list on the new guardian and does not
 * read or write veteran documents, so it is not part of this ceiling.
 */
import http from 'node:http';
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { updateGuardian } from '../routes/guardians.js';
import { permissionsForRoles } from '../utils/permissions.js';

const PAIRING_CHANGE_LIMIT = 100;
const LIMIT_ERROR = 'A guardian save may add or remove at most 100 veteran pairings';
const GUARDIAN_ID = 'guardian-under-test';
const PRIOR_GUARDIAN_ID = 'prior-guardian';
const JSON_BODY_LIMIT = 102400;

const writer = {
    firstName: 'Ada',
    lastName: 'Writer',
    email: 'writer@example.com',
    permissions: permissionsForRoles(['WRITE'])
};

const reader = {
    firstName: 'Rita',
    lastName: 'Reader',
    email: 'reader@example.com',
    permissions: permissionsForRoles(['READ'])
};

function veteranId(index) {
    return `vet-${String(index).padStart(6, '0')}`;
}

function pairingList(start, count) {
    const pairings = [];
    for (let index = start; index < start + count; index += 1) {
        pairings.push({ id: veteranId(index), name: 'Pat Veteran' });
    }
    return pairings;
}

function guardianRecord(pairings) {
    return {
        _id: GUARDIAN_ID,
        _rev: '1-guardian',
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
        veteran: {
            pref_notes: '',
            history: [],
            pairings
        },
        metadata: {
            created_at: '2023-01-01T12:00:00Z',
            created_by: 'Original User'
        }
    };
}

function requestBody(pairings) {
    const body = guardianRecord(pairings);
    delete body._id;
    delete body._rev;
    delete body.metadata;
    return body;
}

function veteranRecord(id) {
    return {
        _id: id,
        _rev: '1-veteran',
        type: 'Veteran',
        name: { first: 'Pat', last: 'Veteran' },
        address: {
            street: '123 Main St',
            city: 'Springfield',
            state: 'IL',
            zip: '62701',
            county: 'Sangamon',
            phone_day: '217-555-1234'
        },
        guardian: {
            id: PRIOR_GUARDIAN_ID,
            name: 'Prior Guardian',
            pref_notes: '',
            history: []
        },
        flight: { history: [] },
        call: { history: [] },
        metadata: {
            created_at: '2023-01-01T12:00:00Z',
            created_by: 'Original User'
        }
    };
}

function documentIdFromUrl(url) {
    const value = String(url);
    const slash = value.lastIndexOf('/');
    return decodeURIComponent(value.slice(slash + 1));
}

function installFetch(storedPairings) {
    const calls = [];
    global.fetch = sinon.stub().callsFake(async (url, options = {}) => {
        const method = options.method || 'GET';
        const urlText = String(url);
        if (urlText.endsWith('/_session')) {
            calls.push({ method, id: '_session', url: urlText, body: null });
            return {
                ok: true,
                status: 200,
                headers: {
                    get(name) {
                        return String(name).toLowerCase() === 'set-cookie'
                            ? 'AuthSession=placeholder'
                            : null;
                    }
                },
                json: async () => ({ ok: true })
            };
        }
        const id = documentIdFromUrl(urlText);
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
        calls.push({ method, id, url: urlText, body });
        if (method === 'GET' && id === GUARDIAN_ID) {
            return {
                ok: true,
                status: 200,
                json: async () => guardianRecord(storedPairings)
            };
        }
        if (method === 'GET' && id.startsWith('vet-')) {
            return {
                ok: true,
                status: 200,
                json: async () => veteranRecord(id)
            };
        }
        if (method === 'PUT') {
            return {
                ok: true,
                status: 200,
                json: async () => ({ id, rev: '2-saved' })
            };
        }
        return {
            ok: false,
            status: 404,
            json: async () => ({ error: 'not_found', reason: 'missing' })
        };
    });
    return calls;
}

function veteranWrites(calls) {
    return calls.filter((call) => call.method === 'PUT' && call.id !== GUARDIAN_ID && call.id !== '_session');
}

function veteranReads(calls) {
    return calls.filter((call) => call.method === 'GET' && call.id !== GUARDIAN_ID && call.id !== '_session');
}

function guardianWrites(calls) {
    return calls.filter((call) => call.method === 'PUT' && call.id === GUARDIAN_ID);
}

function expectNoVeteranSync(calls) {
    const reads = veteranReads(calls).length;
    const writes = veteranWrites(calls).length;
    expect({ reads, writes }, 'veteran pairing sync').to.deep.equal({ reads: 0, writes: 0 });
}

function expectRequestRejectedBeforeSync(calls) {
    expectNoVeteranSync(calls);
    expect(guardianWrites(calls), 'guardian document was written').to.have.length(0);
}

function guardianPutRoute() {
    const route = app._router.stack.find((layer) => (
        layer.route
        && layer.route.path === '/guardians/:id'
        && layer.route.methods.put
    ));
    expect(route, 'PUT /guardians/:id is mounted').to.exist;
    return route.route;
}

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

function close(server) {
    return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
    });
}

async function putJson(port, id, body, { authorization } = {}) {
    const payload = JSON.stringify(body);
    const headers = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
    };
    if (authorization) {
        headers.Authorization = authorization;
    }
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: `/guardians/${id}`,
            method: 'PUT',
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                let parsed = raw;
                try {
                    parsed = JSON.parse(raw);
                } catch {
                    parsed = raw;
                }
                resolve({ status: res.statusCode, body: parsed, bytes: Buffer.byteLength(payload) });
            });
        });
        req.on('error', reject);
        req.end(payload);
    });
}

async function withSignedInWriter(user, run) {
    const route = guardianPutRoute();
    const originalAuthenticate = route.stack[0].handle;
    route.stack[0].handle = function authenticate(req, _res, next) {
        req.user = user;
        next();
    };
    const server = http.createServer(app);
    try {
        const port = await listen(server);
        return await run(port);
    } finally {
        route.stack[0].handle = originalAuthenticate;
        await close(server);
    }
}

describe('guardian pairing change ceiling', () => {
    const originalService = process.env.K_SERVICE;

    beforeEach(() => {
        process.env.K_SERVICE = 'sshf-api';
    });

    afterEach(() => {
        if (originalService === undefined) {
            delete process.env.K_SERVICE;
        } else {
            process.env.K_SERVICE = originalService;
        }
        sinon.restore();
    });

    it('mounts PUT /guardians/:id as authenticate, records:write, database session, then updateGuardian', () => {
        const route = guardianPutRoute();
        expect(route.stack.map((layer) => layer.handle.name)).to.deep.equal([
            'authenticate',
            'requirePermission',
            'session',
            'updateGuardian'
        ]);
        expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['records:write']);
        expect(route.stack[3].handle).to.equal(updateGuardian);
    });

    it('lets the default JSON parser accept a pairing list large enough to fan out, then stops a caller with no bearer token', async () => {
        const pairings = pairingList(0, 1000);
        const body = requestBody(pairings);
        expect(Buffer.byteLength(JSON.stringify(body))).to.be.below(JSON_BODY_LIMIT);
        const calls = installFetch([]);
        const server = http.createServer(app);
        try {
            const port = await listen(server);
            const response = await putJson(port, GUARDIAN_ID, body);
            expect(response.status).to.equal(401);
            expect(response.body.message).to.equal('Unauthorized: No Bearer token provided');
            expectRequestRejectedBeforeSync(calls);
        } finally {
            await close(server);
        }
    });

    it('rejects a records:read caller before any pairing sync', async () => {
        const calls = installFetch([]);
        const response = await withSignedInWriter(reader, (port) => (
            putJson(port, GUARDIAN_ID, requestBody(pairingList(0, 1)))
        ));
        expect(response.status).to.equal(403);
        expect(response.body.requiredPermission).to.equal('records:write');
        expectRequestRejectedBeforeSync(calls);
    });

    it('rejects 101 pairing adds from a records:write caller before any veteran or guardian write', async () => {
        const calls = installFetch([]);
        const added = pairingList(0, PAIRING_CHANGE_LIMIT + 1);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody(added))
        ));
        expectRequestRejectedBeforeSync(calls);
        expect(response.status).to.equal(400);
        expect(response.body).to.deep.equal({ error: LIMIT_ERROR });
    });

    it('rejects 1000 pairing adds that still fit in the default JSON body limit', async () => {
        const calls = installFetch([]);
        const added = pairingList(0, 1000);
        const body = requestBody(added);
        expect(Buffer.byteLength(JSON.stringify(body))).to.be.below(JSON_BODY_LIMIT);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, body)
        ));
        expectRequestRejectedBeforeSync(calls);
        expect(response.status).to.equal(400);
        expect(response.body).to.deep.equal({ error: LIMIT_ERROR });
    }).timeout(15000);

    it('rejects 101 pairing removals before clearing any veteran guardian pointer', async () => {
        const stored = pairingList(0, PAIRING_CHANGE_LIMIT + 1);
        const calls = installFetch(stored);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody([]))
        ));
        expectRequestRejectedBeforeSync(calls);
        expect(response.status).to.equal(400);
        expect(response.body).to.deep.equal({ error: LIMIT_ERROR });
    });

    it('rejects a mix of 51 removals and 50 adds before either sync starts', async () => {
        const stored = pairingList(0, 51);
        const calls = installFetch(stored);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody(pairingList(1000, 50)))
        ));
        expectRequestRejectedBeforeSync(calls);
        expect(response.status).to.equal(400);
        expect(response.body).to.deep.equal({ error: LIMIT_ERROR });
    });

    it('still reassigns every veteran when a save adds exactly 100 pairings', async () => {
        const calls = installFetch([]);
        const added = pairingList(0, PAIRING_CHANGE_LIMIT);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody(added))
        ));
        expect(response.status).to.equal(200);
        const writes = veteranWrites(calls);
        expect(writes).to.have.length(PAIRING_CHANGE_LIMIT);
        const writtenIds = writes.map((call) => call.id).sort();
        expect(writtenIds).to.deep.equal(added.map((pairing) => pairing.id).sort());
        for (const call of writes) {
            expect(call.body._id).to.equal(call.id);
            expect(call.body.guardian.id).to.equal(GUARDIAN_ID);
            expect(call.body.guardian.name).to.equal('Jane Doe');
            expect(call.body.guardian.id).to.not.equal(PRIOR_GUARDIAN_ID);
            const latest = call.body.guardian.history[call.body.guardian.history.length - 1];
            expect(latest.change).to.include('paired to: Jane Doe');
            expect(latest.change).to.include('Ada Writer');
        }
        expect(guardianWrites(calls)).to.have.length(1);
    }).timeout(15000);

    it('still clears every veteran when a save removes exactly 100 pairings', async () => {
        const stored = pairingList(0, PAIRING_CHANGE_LIMIT);
        const calls = installFetch(stored);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody([]))
        ));
        expect(response.status).to.equal(200);
        const writes = veteranWrites(calls);
        expect(writes).to.have.length(PAIRING_CHANGE_LIMIT);
        for (const call of writes) {
            expect(call.body._id).to.equal(call.id);
            expect(call.body.guardian.id).to.equal('');
            expect(call.body.guardian.name).to.equal('');
            const latest = call.body.guardian.history[call.body.guardian.history.length - 1];
            expect(latest.change).to.include('unpaired from: Jane Doe');
        }
    }).timeout(15000);

    it('keeps a stored list longer than the ceiling when the save adds and removes nobody', async () => {
        const stored = pairingList(0, PAIRING_CHANGE_LIMIT + 1);
        const calls = installFetch(stored);
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody(stored.map((pairing) => ({ ...pairing }))))
        ));
        expect(response.status).to.equal(200);
        expectNoVeteranSync(calls);
        expect(guardianWrites(calls)).to.have.length(1);
    });

    it('rejects 101 copies of one new veteran before rewriting that veteran once per copy', async () => {
        const calls = installFetch([]);
        const only = { id: veteranId(1), name: 'Pat Veteran' };
        const response = await withSignedInWriter(writer, (port) => (
            putJson(port, GUARDIAN_ID, requestBody(Array.from({ length: PAIRING_CHANGE_LIMIT + 1 }, () => ({ ...only }))))
        ));
        expectRequestRejectedBeforeSync(calls);
        expect(response.status).to.equal(400);
        expect(response.body).to.deep.equal({ error: LIMIT_ERROR });
    });
});
