/**
 * Flight group must be text. An array or object stored on an active veteran
 * is indexed by waitlist_veteran_groups and the group list sorts those keys
 * with String#localeCompare, which throws and returns 500 for every reader
 * until the stored values are text again.
 *
 * These tests describe the fixed behavior. They fail while a non-string
 * group can be saved or can still fail the group list.
 */
import { expect } from 'chai';
import express from 'express';
import http from 'node:http';
import sinon from 'sinon';
import { buildDesignDoc } from '../scripts/design/build.mjs';
import { createVeteran, updateVeteran } from '../routes/veterans.js';
import { getWaitlistVeteranGroups } from '../routes/waitlist-veteran-groups.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const design = buildDesignDoc(join(repoRoot, 'couchdb', 'design', 'basic'));
const groupMapSource = design.views.waitlist_veteran_groups.map;

const writer = { firstName: 'Ada', lastName: 'Lovelace' };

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
        }
    };
}

function storedVeteran(id, first, last, group) {
    return {
        _id: id,
        _rev: '1-stored',
        type: 'Veteran',
        name: { first, last },
        flight: {
            status: 'Active',
            id: 'None',
            group
        }
    };
}

/**
 * Run the deployed waitlist_veteran_groups map. CouchDB evaluates that
 * function with emit in scope and returns keys through JSON.
 */
function indexWithDeployedMap(docs) {
    const rows = [];
    let currentId = null;
    const emit = (key, value) => {
        rows.push({
            id: currentId,
            key: JSON.parse(JSON.stringify(key)),
            value
        });
    };
    const mapFn = new Function('emit', `const map = ${groupMapSource}; return map;`)(emit);
    for (const doc of docs) {
        currentId = doc._id;
        mapFn(doc);
    }
    return rows;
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

    const app = express();
    app.use(express.json());
    app[method](path, (req, res, next) => {
        req.user = writer;
        req.dbCookie = 'session-cookie';
        Promise.resolve(handler(req, res)).catch(next);
    });

    const server = http.createServer(app);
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

function jsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload
    };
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

describe('non-string veteran flight groups', () => {
    const nonStringGroups = [
        { label: 'one-element array', group: ['North'] },
        { label: 'empty array', group: [] },
        { label: 'object', group: { length: 1 } },
        { label: 'number', group: 4 },
        { label: 'boolean', group: true }
    ];

    for (const sample of nonStringGroups) {
        it(`rejects a ${sample.label} flight group on create before writing`, async () => {
            const result = await invokeJsonRoute({
                method: 'post',
                path: '/veterans',
                rawBody: JSON.stringify(veteranBody(sample.group)),
                handler: createVeteran,
                couch: couchForCreate()
            });

            expect(writeCalls(result.hits), 'create must not write a non-string flight group').to.deep.equal([]);
            expect(result.status).to.equal(400);
            expect(result.body.error).to.include('Validation failed');
            expect(result.body.error).to.match(/group/i);
            expect(result.body.error).to.match(/string/i);
        });

        it(`rejects a ${sample.label} flight group on update before writing`, async () => {
            const current = storedVeteran('vet-1', 'John', 'Smith', '20-1');
            current.address = veteranBody('20-1').address;
            current.name = veteranBody('20-1').name;
            const result = await invokeJsonRoute({
                method: 'put',
                path: '/veterans/:id',
                rawBody: JSON.stringify(veteranBody(sample.group)),
                handler: updateVeteran,
                couch: couchForUpdate(current)
            });

            expect(writeCalls(result.hits), 'update must not write a non-string flight group').to.deep.equal([]);
            expect(result.status).to.equal(400);
            expect(result.body.error).to.include('Validation failed');
            expect(result.body.error).to.match(/group/i);
            expect(result.body.error).to.match(/string/i);
        });
    }

    it('still stores a string flight group on create and update', async () => {
        const created = await invokeJsonRoute({
            method: 'post',
            path: '/veterans',
            rawBody: JSON.stringify(veteranBody('20-1')),
            handler: createVeteran,
            couch: couchForCreate()
        });
        expect(created.status).to.equal(201);
        const createWrites = writeCalls(created.hits);
        expect(createWrites).to.have.length(1);
        expect(JSON.parse(createWrites[0].body).flight.group).to.equal('20-1');

        const current = storedVeteran('vet-1', 'John', 'Smith', '100-2');
        current.address = veteranBody('100-2').address;
        current.name = veteranBody('100-2').name;
        const updated = await invokeJsonRoute({
            method: 'put',
            path: '/veterans/:id',
            rawBody: JSON.stringify(veteranBody('20-1')),
            handler: updateVeteran,
            couch: couchForUpdate(current)
        });
        expect(updated.status).to.equal(200);
        const updateWrites = writeCalls(updated.hits);
        expect(updateWrites).to.have.length(1);
        expect(JSON.parse(updateWrites[0].body).flight.group).to.equal('20-1');
        expect(JSON.parse(updateWrites[0].body).flight.status).to.equal('Active');
    });

    describe('GET /waitlist/veteran-groups', () => {
        let req;
        let res;

        beforeEach(() => {
            req = { dbCookie: 'session-cookie' };
            res = {
                status: sinon.stub().returnsThis(),
                json: sinon.spy()
            };
        });

        afterEach(() => {
            sinon.restore();
        });

        function stubView(rows) {
            global.fetch = sinon.stub().resolves({
                ok: true,
                status: 200,
                json: async () => ({ rows })
            });
        }

        function assertGroupsAvailable(knownGroups) {
            expect(res.status.called && res.status.firstCall.args[0] !== 200).to.equal(false);
            expect(res.json.calledOnce).to.be.true;
            const body = res.json.firstCall.args[0];
            expect(body).to.be.an('array');
            for (const entry of body) {
                expect(entry.group).to.be.a('string');
                expect(entry.names).to.be.an('array');
            }
            for (const known of knownGroups) {
                const match = body.find((entry) => entry.group === known.group);
                expect(match, `missing string group ${known.group}`).to.not.equal(undefined);
                expect(match.names).to.include(known.name);
            }
            const indexes = knownGroups.map((known) => body.findIndex((entry) => entry.group === known.group));
            const sorted = [...indexes].sort((left, right) => left - right);
            expect(indexes).to.deep.equal(sorted);
        }

        it('stays available when two active veterans have array groups and other groups are text', async () => {
            const docs = [
                storedVeteran('vet-array-1', 'Ada', 'Lovelace', ['North']),
                storedVeteran('vet-array-2', 'Grace', 'Hopper', ['South']),
                storedVeteran('vet-text-1', 'Katherine', 'Johnson', '100-2'),
                storedVeteran('vet-text-2', 'Margaret', 'Hamilton', '20-1')
            ];
            const indexed = indexWithDeployedMap(docs);
            const rows = [
                ...indexed,
                { id: 'vet-object', key: { length: 1 }, value: 'Mary Jackson' }
            ];
            stubView(rows);

            await getWaitlistVeteranGroups(req, res);
            assertGroupsAvailable([
                { group: '20-1', name: 'Margaret Hamilton' },
                { group: '100-2', name: 'Katherine Johnson' }
            ]);

            res.status.resetHistory();
            res.json.resetHistory();
            await getWaitlistVeteranGroups(req, res);
            assertGroupsAvailable([
                { group: '20-1', name: 'Margaret Hamilton' },
                { group: '100-2', name: 'Katherine Johnson' }
            ]);
        });

        it('does not return a non-string group when the view has a single array key', async () => {
            const docs = [storedVeteran('vet-array-only', 'Ada', 'Lovelace', ['North'])];
            stubView(indexWithDeployedMap(docs));

            await getWaitlistVeteranGroups(req, res);

            expect(res.status.called && res.status.firstCall.args[0] !== 200).to.equal(false);
            expect(res.json.calledOnce).to.be.true;
            const body = res.json.firstCall.args[0];
            expect(body).to.be.an('array');
            for (const entry of body) {
                expect(entry.group).to.be.a('string');
            }
        });
    });
});
