/**
 * Help docs read endpoints (issue #250, plan items 26–29, 33–34, 43).
 *
 * routes/help.js exports:
 * - getHelpDocs / createGetHelpDocs
 * - getHelpDoc / createGetHelpDoc
 * - getHelpAsset / createGetHelpAsset
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import {
    HELP_FIXTURE_DIR,
    createReq,
    createRes,
    loadModule,
    restoreEnv,
    userFor
} from './help_helpers.js';

async function loadHelpRoutes() {
    const mod = await loadModule('../routes/help.js', 'routes/help.js');
    expect(mod.getHelpDocs, 'getHelpDocs').to.be.a('function');
    expect(mod.getHelpDoc, 'getHelpDoc').to.be.a('function');
    expect(mod.getHelpAsset, 'getHelpAsset').to.be.a('function');
    return mod;
}

async function loadFixtureDocs() {
    const { loadHelpDocs } = await loadModule('../models/help_docs.js', 'models/help_docs.js');
    return loadHelpDocs({ docsDir: HELP_FIXTURE_DIR });
}

function handlerFor(mod, exportName, docs) {
    const factoryName = `create${exportName[0].toUpperCase()}${exportName.slice(1)}`;
    if (typeof mod[factoryName] === 'function') {
        return mod[factoryName]({ docs });
    }
    return mod[exportName];
}

function findRoute(method, path) {
    return app._router.stack.find((layer) => (
        layer.route && layer.route.path === path && layer.route.methods[method]
    ));
}

describe('Help docs routes', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        sinon.restore();
        restoreEnv(originalEnv);
    });

    it('lists topics in order with sections and returns 401 without a token', async () => {
        const help = await loadHelpRoutes();
        const docs = await loadFixtureDocs();
        const handler = handlerFor(help, 'getHelpDocs', docs);
        const res = createRes();
        await handler(createReq({ user: userFor(['READ']) }), res);

        expect(res.statusCode === null || res.statusCode === 200).to.equal(true);
        expect(res.body.topics).to.be.an('array');
        expect(res.body.topics.map((topic) => topic.slug)).to.deep.equal([
            'overview',
            'flights-and-roster',
            'getting-help'
        ]);
        expect(res.body.topics[1].sections.map((section) => section.anchor)).to.include('training-check-in');
        expect(res.body.version).to.exist;

        const route = findRoute('get', '/help/docs');
        expect(route, 'GET /help/docs is mounted').to.exist;
        const unauth = createRes();
        let nextCalled = false;
        await route.route.stack[0].handle({ headers: {} }, unauth, () => {
            nextCalled = true;
        });
        expect(nextCalled).to.equal(false);
        expect(unauth.statusCode).to.equal(401);
    });

    it('returns markdown and sections for a slug and 404 for an unknown slug', async () => {
        const help = await loadHelpRoutes();
        const docs = await loadFixtureDocs();
        const handler = handlerFor(help, 'getHelpDoc', docs);

        const ok = createRes();
        await handler(createReq({
            user: userFor(['READ']),
            params: { slug: 'flights-and-roster' }
        }), ok);
        expect(ok.statusCode === null || ok.statusCode === 200).to.equal(true);
        expect(ok.body.slug).to.equal('flights-and-roster');
        expect(ok.body.title).to.equal('Flights and the flight roster');
        expect(ok.body.markdown).to.include('{#training-check-in}');
        expect(ok.body.markdown).to.not.match(/^---/);
        expect(ok.body.sections).to.be.an('array').that.is.not.empty;
        expect(ok.body.routes).to.deep.equal(['/flights', '/search-flights', '/flights/details']);

        const missing = createRes();
        await handler(createReq({
            user: userFor(['READ']),
            params: { slug: 'no-such-topic' }
        }), missing);
        expect(missing.statusCode).to.equal(404);
    });

    it('returns PNG bytes and 404s traversal, encoded traversal, non-png names, and unknown files', async () => {
        const help = await loadHelpRoutes();
        const docs = await loadFixtureDocs();
        const handler = handlerFor(help, 'getHelpAsset', docs);

        const ok = createRes();
        const chunks = [];
        ok.write = (chunk) => {
            chunks.push(chunk);
            return true;
        };
        ok.end = (chunk) => {
            if (chunk) {
                chunks.push(chunk);
            }
            ok.body = Buffer.concat(chunks.map((item) => Buffer.from(item)));
            return ok;
        };
        await handler(createReq({
            user: userFor(['READ']),
            params: { file: 'sample-figure.png' }
        }), ok);
        const bytes = Buffer.isBuffer(ok.body) ? ok.body : Buffer.from(ok.body ?? []);
        expect(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).to.equal(true);

        for (const file of ['../00-overview.md', '..%2f00-overview.md', 'sample-figure.jpg', 'unknown.png', 'Sample-Figure.png']) {
            const res = createRes();
            await handler(createReq({
                user: userFor(['READ']),
                params: { file }
            }), res);
            expect(res.statusCode, file).to.equal(404);
        }
    });

    it('serves docs when AI_HELP_ENABLED is false', async () => {
        const help = await loadHelpRoutes();
        process.env.AI_HELP_ENABLED = 'false';
        const docs = await loadFixtureDocs();
        const handler = handlerFor(help, 'getHelpDocs', docs);
        const res = createRes();
        await handler(createReq({ user: userFor(['REVIEW']) }), res);
        expect(res.statusCode === null || res.statusCode === 200).to.equal(true);
        expect(res.body.topics).to.be.an('array').that.is.not.empty;
    });

    it('sets Cache-Control private, max-age=3600 on asset responses', async () => {
        const help = await loadHelpRoutes();
        const docs = await loadFixtureDocs();
        const handler = handlerFor(help, 'getHelpAsset', docs);
        const res = createRes();
        res.write = () => true;
        res.end = () => res;
        await handler(createReq({
            user: userFor(['READ']),
            params: { file: 'sample-figure.png' }
        }), res);
        expect(res.headers['cache-control']).to.equal('private, max-age=3600');
    });

    it('returns 403 on Cloud Run for a roleless user on all four help endpoints', async () => {
        await loadHelpRoutes();
        process.env.K_SERVICE = 'sshf-api';
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';
        const keys = [
            ['post', '/help/ask'],
            ['get', '/help/docs'],
            ['get', '/help/docs/:slug'],
            ['get', '/help/assets/:file']
        ];
        for (const [method, path] of keys) {
            const route = findRoute(method, path);
            expect(route, `${method.toUpperCase()} ${path}`).to.exist;
            const gate = route.route.stack[1].handle;
            const res = createRes();
            let nextCalled = false;
            gate({ user: { authorizationRoles: [], permissions: [] } }, res, () => {
                nextCalled = true;
            });
            expect(nextCalled, path).to.equal(false);
            expect(res.statusCode, path).to.equal(403);
        }
    });

    it('lets READ, WRITE, FULL, MEDICAL, and REVIEW pass the access gate on the docs endpoints', async () => {
        await loadHelpRoutes();
        delete process.env.K_SERVICE;
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';
        process.env.AUTHZ_ROLE_WRITE_GROUPS = 'write-group@example.org';
        process.env.AUTHZ_ROLE_FULL_GROUPS = 'full-group@example.org';
        process.env.AUTHZ_ROLE_MEDICAL_GROUPS = 'medical-group@example.org';
        process.env.AUTHZ_ROLE_REVIEW_GROUPS = 'review-group@example.org';

        for (const path of ['/help/docs', '/help/docs/:slug', '/help/assets/:file']) {
            const route = findRoute('get', path);
            expect(route, `GET ${path}`).to.exist;
            const gate = route.route.stack[1].handle;
            for (const role of ['READ', 'WRITE', 'FULL', 'MEDICAL', 'REVIEW']) {
                const res = createRes();
                let nextCalled = false;
                gate({ user: userFor([role]) }, res, () => {
                    nextCalled = true;
                });
                expect(nextCalled, `${role} ${path}`).to.equal(true);
            }
        }
    });
});
