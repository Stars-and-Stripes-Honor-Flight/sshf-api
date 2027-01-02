import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { requirePermission } from '../utils/auth.js';
import { dbSession, reviewDbSession } from '../utils/db.js';
import { ROUTE_PERMISSIONS, permissionsForRoles } from '../utils/permissions.js';

/**
 * Routes that are not gated by requirePermission. /api-docs is an app.use
 * mount rather than a method route and is asserted separately.
 */
const PUBLIC_ROUTES = new Set([
    'GET /openapi.json',
    'POST /review/applications',
    'GET /user/permissions'
]);

const HELP_ROUTES = new Set([
    'POST /help/ask',
    'GET /help/docs',
    'GET /help/docs/:slug',
    'GET /help/assets/:file'
]);

const ROLE_ENV = {
    AUTHZ_ROLE_READ_GROUPS: 'sshf_app_dev_read_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_WRITE_GROUPS: 'sshf_app_dev_write_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_FULL_GROUPS: 'sshf_app_dev_full_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_MEDICAL_GROUPS: 'sshf_app_dev_medical_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_REVIEW_GROUPS: 'sshf_app_dev_review_access@starsandstripeshonorflight.org'
};

function routeKey(method, path) {
    return `${method.toUpperCase()} ${path}`;
}

function listRoutes() {
    const routes = [];
    for (const layer of app._router.stack) {
        if (!layer.route) {
            continue;
        }
        const methods = Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]);
        for (const method of methods) {
            routes.push({
                method: method.toUpperCase(),
                path: layer.route.path,
                key: routeKey(method, layer.route.path),
                stack: layer.route.stack
            });
        }
    }
    return routes;
}

function createRes() {
    return {
        statusCode: null,
        body: null,
        headers: {},
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
        setHeader(name, value) {
            this.headers[name.toLowerCase()] = value;
            return this;
        }
    };
}

function permissionGate(route) {
    const names = route.stack.map((layer) => layer.handle.name);
    const authIndex = names.indexOf('authenticate');
    return {
        names,
        authIndex,
        gate: authIndex >= 0 ? route.stack[authIndex + 1] : undefined
    };
}

function invokeGate(route, user) {
    const { gate } = permissionGate(route);
    const res = createRes();
    let nextCalled = false;
    gate.handle({ user }, res, () => {
        nextCalled = true;
    });
    return { res, nextCalled };
}

function userFor(roleIds) {
    return {
        email: 'volunteer@starsandstripeshonorflight.org',
        authorizationRoles: roleIds,
        permissions: permissionsForRoles(roleIds)
    };
}

function isReviewRoute(route) {
    return route.path.startsWith('/review/');
}

function readWouldAllow(route) {
    if (route.method === 'GET' && !isReviewRoute(route)) {
        return true;
    }
    // POST /search/structured (#172) and POST /search/interpret (#174) are records:read, same as POST /query.
    return route.method === 'POST' && (
        route.path === '/query'
        || route.path === '/search/structured'
        || route.path === '/search/interpret'
    );
}

function isRecordWrite(route) {
    const records = route.path.startsWith('/veterans') || route.path.startsWith('/guardians');
    return records && ['POST', 'PUT', 'PATCH'].includes(route.method);
}

function isRateLimitLayer(layer) {
    const handle = layer.handle;
    return Boolean(
        handle
        && !layer.route
        && typeof handle.resetKey === 'function'
        && typeof handle.getKey === 'function'
    );
}

describe('Phase 3 route permissions', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        for (const key of Object.keys(process.env)) {
            if (!(key in originalEnv)) {
                delete process.env[key];
            }
        }
        for (const [key, value] of Object.entries(originalEnv)) {
            process.env[key] = value;
        }
    });

    describe('router matrix', () => {
        const routes = listRoutes();

        it('mounts /api-docs without requirePermission', () => {
            const apiDocs = app._router.stack.find((layer) => (
                !layer.route && layer.regexp && layer.regexp.test('/api-docs')
            ));
            expect(apiDocs, '/api-docs mount').to.exist;
            expect(routes.some((route) => route.path.startsWith('/api-docs'))).to.equal(false);
        });

        it('puts authenticate then requirePermission on every protected route', () => {
            const seen = new Set();
            for (const route of routes) {
                seen.add(route.key);
                if (PUBLIC_ROUTES.has(route.key)) {
                    const names = route.stack.map((layer) => layer.handle.name);
                    expect(names, route.key).to.not.include('requirePermission');
                    continue;
                }
                if (HELP_ROUTES.has(route.key)) {
                    continue;
                }

                const { names, authIndex, gate } = permissionGate(route);
                expect(authIndex, `${route.key} authenticate`).to.be.at.least(0);
                expect(names[authIndex + 1], `${route.key} follows authenticate`).to.equal('requirePermission');
                expect(gate.handle.requiredPermissions, route.key).to.deep.equal(ROUTE_PERMISSIONS[route.key]);
                expect(ROUTE_PERMISSIONS[route.key], route.key).to.be.an('array').that.is.not.empty;
            }

            for (const key of Object.keys(ROUTE_PERMISSIONS)) {
                expect(seen.has(key), `missing mounted route ${key}`).to.equal(true);
            }
            for (const key of PUBLIC_ROUTES) {
                expect(seen.has(key), `missing public route ${key}`).to.equal(true);
            }
            for (const key of HELP_ROUTES) {
                expect(seen.has(key), `missing help route ${key}`).to.equal(true);
            }
        });

        it('keeps public auth routes on authenticate only', () => {
            for (const key of ['GET /user/permissions']) {
                const route = routes.find((item) => item.key === key);
                expect(route, key).to.exist;
                expect(route.stack[0].handle.name).to.equal('authenticate');
                expect(route.stack.some((layer) => layer.handle.name === 'requirePermission')).to.equal(false);
                expect(route.stack.some((layer) => layer.handle.name === 'authorize')).to.equal(false);
            }

            const intake = routes.find((item) => item.key === 'POST /review/applications');
            expect(intake.stack[0].handle.name).to.equal('authenticateIntake');
            expect(intake.stack.some((layer) => layer.handle.name === 'authorize')).to.equal(false);
        });

        describe('app-wide rate limit', () => {
            it('keeps authenticate first and mounts the global limiter ahead of every route', () => {
                const mounted = [];
                app._router.stack.forEach((layer, index) => {
                    if (!layer.route) {
                        return;
                    }
                    const methods = Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]);
                    for (const method of methods) {
                        mounted.push({
                            key: `${method.toUpperCase()} ${layer.route.path}`,
                            index,
                            name: layer.route.stack[0].handle.name
                        });
                    }
                });
                const dataRoutes = mounted.filter((route) => route.key !== 'GET /openapi.json');
                // #172 adds GET /search/catalog and POST /search/structured; #174 adds POST /search/interpret.
                // #85 adds POST /exports/full.
                // #250 adds POST /help/ask, GET /help/docs, GET /help/docs/:slug, and GET /help/assets/:file.
                expect(dataRoutes).to.have.length(77);
                for (const route of dataRoutes) {
                    expect(['authenticate', 'authenticateIntake'], route.key).to.include(route.name);
                }

                const limiterIndexes = app._router.stack
                    .map((layer, index) => ({ layer, index }))
                    .filter(({ layer }) => isRateLimitLayer(layer))
                    .map(({ index }) => index);
                expect(limiterIndexes, 'global rate limiter is mounted ahead of the routes').to.not.be.empty;
                for (const route of dataRoutes) {
                    for (const limiterIndex of limiterIndexes) {
                        expect(limiterIndex, route.key).to.be.below(route.index);
                    }
                }
            });
        });
    });

    describe('requirePermission', () => {
        const originalDevOverride = process.env.AUTHZ_DEV_OVERRIDE_ROLES;

        beforeEach(() => {
            delete process.env.K_SERVICE;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            Object.assign(process.env, ROLE_ENV);
        });

        afterEach(() => {
            if (originalDevOverride === undefined) {
                delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            } else {
                process.env.AUTHZ_DEV_OVERRIDE_ROLES = originalDevOverride;
            }
        });

        it('calls next when every listed permission is held', () => {
            const res = createRes();
            let nextCalled = false;
            requirePermission('records:read', 'records:write')(
                { user: userFor(['WRITE']) },
                res,
                () => { nextCalled = true; }
            );
            expect(nextCalled).to.equal(true);
            expect(res.statusCode).to.equal(null);
        });

        it('returns 403 with requiredPermission when a held role lacks one permission', () => {
            const res = createRes();
            let nextCalled = false;
            requirePermission('records:read', 'records:delete')(
                { user: userFor(['WRITE']) },
                res,
                () => { nextCalled = true; }
            );
            expect(nextCalled).to.equal(false);
            expect(res.statusCode).to.equal(403);
            expect(res.body).to.deep.equal({
                message: 'Forbidden: requires permission records:delete',
                requiredPermission: 'records:delete'
            });
        });

        it('returns the account-not-permitted body when the user holds no role', () => {
            const res = createRes();
            requirePermission('records:read')(
                { user: { authorizationRoles: [], permissions: [] } },
                res,
                () => {}
            );
            expect(res.body).to.deep.equal({ message: 'Forbidden: Account not permitted' });
            expect(res.body).to.not.have.property('requiredPermission');
        });

        it('fails closed on Cloud Run even when no groups are configured', () => {
            for (const key of Object.keys(process.env)) {
                if (key.startsWith('AUTHZ_ROLE_')) {
                    delete process.env[key];
                }
            }
            process.env.K_SERVICE = 'sshf-api';
            const res = createRes();
            let nextCalled = false;
            requirePermission('records:read')(
                { user: { permissions: [] } },
                res,
                () => { nextCalled = true; }
            );
            expect(nextCalled).to.equal(false);
            expect(res.statusCode).to.equal(403);
            expect(res.body).to.deep.equal({ message: 'Forbidden: Account not permitted' });
        });

        it('leaves the gate open off Cloud Run when no role groups are configured', () => {
            delete process.env.K_SERVICE;
            for (const key of Object.keys(process.env)) {
                if (key.startsWith('AUTHZ_ROLE_')) {
                    delete process.env[key];
                }
            }
            const res = createRes();
            let nextCalled = false;
            requirePermission('records:delete')(
                { user: { permissions: [] } },
                res,
                () => { nextCalled = true; }
            );
            expect(nextCalled).to.equal(true);
            expect(res.statusCode).to.equal(null);
        });
    });

    describe('role behavior', () => {
        const protectedRoutes = listRoutes().filter((route) => (
            !PUBLIC_ROUTES.has(route.key) && !HELP_ROUTES.has(route.key)
        ));

        beforeEach(() => {
            delete process.env.K_SERVICE;
            Object.assign(process.env, ROLE_ENV);
        });

        function expectAllowed(roleIds, route) {
            const result = invokeGate(route, userFor(roleIds));
            expect(result.nextCalled, `${roleIds.join('+') || 'none'} ${route.key}`).to.equal(true);
            expect(result.res.statusCode, route.key).to.equal(null);
        }

        function expectDenied(roleIds, route) {
            const result = invokeGate(route, userFor(roleIds));
            expect(result.nextCalled, `${roleIds.join('+') || 'none'} ${route.key}`).to.equal(false);
            expect(result.res.statusCode, route.key).to.equal(403);
            expect(result.res.body.message, route.key).to.equal(
                `Forbidden: requires permission ${result.res.body.requiredPermission}`
            );
            expect(result.res.body.requiredPermission, route.key).to.be.a('string').that.is.not.empty;
        }

        it('lets READ read and export, and forbids other writes', () => {
            for (const route of protectedRoutes) {
                if (readWouldAllow(route)) {
                    expectAllowed(['READ'], route);
                } else {
                    expectDenied(['READ'], route);
                }
            }
        });

        it('lets WRITE update records, including medical indicators, and forbids admin, flight management, and review', () => {
            for (const route of protectedRoutes) {
                const allowed = !isReviewRoute(route) && (readWouldAllow(route) || isRecordWrite(route));
                if (allowed) {
                    expectAllowed(['WRITE'], route);
                } else {
                    expectDenied(['WRITE'], route);
                }
            }

            const medicalForm = protectedRoutes.find((route) => route.key === 'PATCH /veterans/:id/medical-form');
            const medicalReview = protectedRoutes.find((route) => route.key === 'PATCH /veterans/:id/medical-review');
            expectAllowed(['WRITE'], medicalForm);
            expectAllowed(['WRITE'], medicalReview);

            const deleteVeteran = invokeGate(
                protectedRoutes.find((route) => route.key === 'DELETE /veterans/:id'),
                userFor(['WRITE'])
            );
            expect(deleteVeteran.res.body.requiredPermission).to.equal('records:delete');

            for (const key of ['POST /flights/:id/complete', 'POST /flights/future-status/activate']) {
                const route = protectedRoutes.find((item) => item.key === key);
                expect(route, `${key} is mounted`).to.exist;
                const result = invokeGate(route, userFor(['WRITE']));
                expect(result.nextCalled, key).to.equal(false);
                expect(result.res.statusCode, key).to.equal(403);
                expect(result.res.body.requiredPermission, key).to.equal('flights:manage');
            }
        });

        it('lets FULL do everything except review and medical', () => {
            for (const route of protectedRoutes) {
                if (isReviewRoute(route)) {
                    expectDenied(['FULL'], route);
                } else {
                    expectAllowed(['FULL'], route);
                }
            }
            const review = invokeGate(
                protectedRoutes.find((route) => route.key === 'GET /review/applications'),
                userFor(['FULL'])
            );
            expect(review.res.body.requiredPermission).to.equal('applications:review');
            const accept = invokeGate(
                protectedRoutes.find((route) => route.key === 'POST /review/applications/:id/accept'),
                userFor(['FULL'])
            );
            expect(accept.res.body.requiredPermission).to.equal('applications:accept');
        });

        it('lets REVIEW review and accept, and forbids logistics', () => {
            for (const route of protectedRoutes) {
                if (isReviewRoute(route)) {
                    expectAllowed(['REVIEW'], route);
                } else {
                    expectDenied(['REVIEW'], route);
                }
            }
        });

        it('forbids MEDICAL alone on every current route', () => {
            for (const route of protectedRoutes) {
                expectDenied(['MEDICAL'], route);
            }
        });

        it('forbids a signed-in user with no role without naming a permission', () => {
            const search = protectedRoutes.find((route) => route.key === 'GET /search');
            const result = invokeGate(search, {
                authorizationRoles: [],
                permissions: []
            });
            expect(result.nextCalled).to.equal(false);
            expect(result.res.statusCode).to.equal(403);
            expect(result.res.body).to.deep.equal({ message: 'Forbidden: Account not permitted' });
        });
    });

    describe('PATCH /veterans/:id/mail-call-notes', () => {
        it('requires records:write for PATCH /veterans/:id/mail-call-notes', () => {
            expect(ROUTE_PERMISSIONS['PATCH /veterans/:id/mail-call-notes'])
                .to.deep.equal(['records:write']);
        });

        it('mounts PATCH /veterans/:id/mail-call-notes with the same middleware order as mail-call-received', () => {
            const routes = listRoutes();
            const sibling = routes.find((item) => item.key === 'PATCH /veterans/:id/mail-call-received');
            const route = routes.find((item) => item.key === 'PATCH /veterans/:id/mail-call-notes');
            expect(route, 'PATCH /veterans/:id/mail-call-notes is mounted').to.exist;
            const siblingNames = sibling.stack.map((layer) => layer.handle.name);
            const names = route.stack.map((layer) => layer.handle.name);
            expect(names.slice(0, 3)).to.deep.equal(siblingNames.slice(0, 3));
            expect(names[3]).to.equal('updateVeteranMailCallNotes');
            expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['records:write']);
        });
    });

    describe('GET /review/applications/:id/possible-matches', () => {
        it('requires applications:review, same as GET /review/applications/:id', () => {
            expect(ROUTE_PERMISSIONS['GET /review/applications/:id/possible-matches'])
                .to.deep.equal(['applications:review']);
            expect(ROUTE_PERMISSIONS['GET /review/applications/:id/possible-matches'])
                .to.deep.equal(ROUTE_PERMISSIONS['GET /review/applications/:id']);
        });

        it('mounts authenticate, requirePermission, both database sessions, and listPossibleMatches', () => {
            const route = listRoutes().find((item) => (
                item.key === 'GET /review/applications/:id/possible-matches'
            ));
            expect(route, 'GET /review/applications/:id/possible-matches is mounted').to.exist;
            expect(route.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'session',
                'session',
                'listPossibleMatches'
            ]);
            expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['applications:review']);
            expect(route.stack[2].handle).to.equal(dbSession);
            expect(route.stack[3].handle).to.equal(reviewDbSession);
            expect(route.stack[4].handle.name).to.equal('listPossibleMatches');
        });
    });

    describe('GET /reports', () => {
        const originalDevOverride = process.env.AUTHZ_DEV_OVERRIDE_ROLES;

        beforeEach(() => {
            delete process.env.K_SERVICE;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            Object.assign(process.env, ROLE_ENV);
        });

        afterEach(() => {
            if (originalDevOverride === undefined) {
                delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            } else {
                process.env.AUTHZ_DEV_OVERRIDE_ROLES = originalDevOverride;
            }
        });

        it('requires exports:read for GET /reports and GET /reports/:id', () => {
            expect(ROUTE_PERMISSIONS['GET /reports']).to.deep.equal(['exports:read']);
            expect(ROUTE_PERMISSIONS['GET /reports/:id']).to.deep.equal(['exports:read']);
        });

        it('lets READ pass on both report routes and rejects a MEDICAL-only user', () => {
            for (const key of ['GET /reports', 'GET /reports/:id']) {
                const route = listRoutes().find((item) => item.key === key);
                expect(route, `${key} is mounted`).to.exist;

                const allowed = invokeGate(route, userFor(['READ']));
                expect(allowed.nextCalled, key).to.equal(true);
                expect(allowed.res.statusCode, key).to.equal(null);

                const denied = invokeGate(route, userFor(['MEDICAL']));
                expect(denied.nextCalled, key).to.equal(false);
                expect(denied.res.statusCode, key).to.equal(403);
                expect(denied.res.body, key).to.deep.equal({
                    message: 'Forbidden: requires permission exports:read',
                    requiredPermission: 'exports:read'
                });
            }
        });

        it('mounts the list without a database session and the run route with dbSession after the export routes', () => {
            const routes = listRoutes();
            const keys = routes.map((item) => item.key);
            const list = routes.find((item) => item.key === 'GET /reports');
            const run = routes.find((item) => item.key === 'GET /reports/:id');
            expect(list, 'GET /reports is mounted').to.exist;
            expect(run, 'GET /reports/:id is mounted').to.exist;
            expect(keys.indexOf('GET /reports')).to.be.above(keys.indexOf('GET /exports/tourlead'));
            expect(keys.indexOf('GET /reports/:id')).to.be.above(keys.indexOf('GET /reports'));

            expect(list.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'listReports'
            ]);
            expect(list.stack.some((layer) => layer.handle === dbSession)).to.equal(false);
            expect(list.stack[1].handle.requiredPermissions).to.deep.equal(['exports:read']);

            expect(run.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'session',
                'runReport'
            ]);
            expect(run.stack[2].handle).to.equal(dbSession);
            expect(run.stack[1].handle.requiredPermissions).to.deep.equal(['exports:read']);
        });
    });

    describe('GET /dashboard', () => {
        const originalDevOverride = process.env.AUTHZ_DEV_OVERRIDE_ROLES;

        beforeEach(() => {
            delete process.env.K_SERVICE;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            Object.assign(process.env, ROLE_ENV);
        });

        afterEach(() => {
            if (originalDevOverride === undefined) {
                delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            } else {
                process.env.AUTHZ_DEV_OVERRIDE_ROLES = originalDevOverride;
            }
        });

        it('requires records:read for GET /dashboard', () => {
            expect(ROUTE_PERMISSIONS['GET /dashboard']).to.deep.equal(['records:read']);
        });

        it('lets READ pass and rejects a MEDICAL-only user before the handler', () => {
            const route = listRoutes().find((item) => item.key === 'GET /dashboard');
            expect(route, 'GET /dashboard is mounted').to.exist;

            const allowed = invokeGate(route, userFor(['READ']));
            expect(allowed.nextCalled).to.equal(true);
            expect(allowed.res.statusCode).to.equal(null);

            const denied = invokeGate(route, userFor(['MEDICAL']));
            expect(denied.nextCalled).to.equal(false);
            expect(denied.res.statusCode).to.equal(403);
            expect(denied.res.body).to.deep.equal({
                message: 'Forbidden: requires permission records:read',
                requiredPermission: 'records:read'
            });
            expect(route.stack[route.stack.length - 1].handle.name).to.equal('getDashboard');
        });

        it('mounts authenticate, requirePermission, and dbSession before getDashboard', () => {
            const route = listRoutes().find((item) => item.key === 'GET /dashboard');
            expect(route, 'GET /dashboard is mounted').to.exist;
            expect(route.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'session',
                'getDashboard'
            ]);
            expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['records:read']);
            expect(route.stack[2].handle).to.equal(dbSession);
        });

        it('returns 401 from authenticate before the handler runs', async () => {
            const route = listRoutes().find((item) => item.key === 'GET /dashboard');
            expect(route, 'GET /dashboard is mounted').to.exist;
            global.fetch = sinon.stub();
            const res = createRes();
            let nextCalled = false;
            await route.stack[0].handle({ headers: {} }, res, () => {
                nextCalled = true;
            });
            expect(nextCalled).to.equal(false);
            expect(res.statusCode).to.equal(401);
            expect(res.body).to.deep.equal({ message: 'Unauthorized: No Bearer token provided' });
            expect(global.fetch.called).to.equal(false);
            expect(route.stack[0].handle.name).to.equal('authenticate');
        });
    });

    describe('structured search', () => {
        const originalDevOverride = process.env.AUTHZ_DEV_OVERRIDE_ROLES;
        const keys = ['GET /search/catalog', 'POST /search/structured'];

        beforeEach(() => {
            delete process.env.K_SERVICE;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            Object.assign(process.env, ROLE_ENV);
        });

        afterEach(() => {
            if (originalDevOverride === undefined) {
                delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            } else {
                process.env.AUTHZ_DEV_OVERRIDE_ROLES = originalDevOverride;
            }
        });

        it('requires records:read for GET /search/catalog and POST /search/structured', () => {
            expect(ROUTE_PERMISSIONS['GET /search/catalog']).to.deep.equal(['records:read']);
            expect(ROUTE_PERMISSIONS['POST /search/structured']).to.deep.equal(['records:read']);
        });

        it('lets READ pass and rejects REVIEW-only and a user with no role', () => {
            for (const key of keys) {
                const route = listRoutes().find((item) => item.key === key);
                expect(route, `${key} is mounted`).to.exist;

                const allowed = invokeGate(route, userFor(['READ']));
                expect(allowed.nextCalled, key).to.equal(true);
                expect(allowed.res.statusCode, key).to.equal(null);

                const review = invokeGate(route, userFor(['REVIEW']));
                expect(review.nextCalled, key).to.equal(false);
                expect(review.res.statusCode, key).to.equal(403);
                expect(review.res.body, key).to.deep.equal({
                    message: 'Forbidden: requires permission records:read',
                    requiredPermission: 'records:read'
                });

                const none = invokeGate(route, {
                    authorizationRoles: [],
                    permissions: []
                });
                expect(none.nextCalled, key).to.equal(false);
                expect(none.res.statusCode, key).to.equal(403);
                expect(none.res.body, key).to.deep.equal({
                    message: 'Forbidden: Account not permitted'
                });
            }
        });

        it('mounts the catalog without a database session and structured search with dbSession', () => {
            const catalog = listRoutes().find((item) => item.key === 'GET /search/catalog');
            const structured = listRoutes().find((item) => item.key === 'POST /search/structured');
            expect(catalog, 'GET /search/catalog is mounted').to.exist;
            expect(structured, 'POST /search/structured is mounted').to.exist;

            expect(catalog.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'getSearchCatalog'
            ]);
            expect(catalog.stack.some((layer) => layer.handle === dbSession)).to.equal(false);
            expect(catalog.stack[1].handle.requiredPermissions).to.deep.equal(['records:read']);

            expect(structured.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'session',
                'postStructuredSearch'
            ]);
            expect(structured.stack[2].handle).to.equal(dbSession);
            expect(structured.stack[2].handle.name).to.equal('session');
            expect(structured.stack[1].handle.requiredPermissions).to.deep.equal(['records:read']);
        });

        it('returns 401 from authenticate before either handler runs', async () => {
            global.fetch = sinon.stub();
            for (const key of keys) {
                const route = listRoutes().find((item) => item.key === key);
                expect(route, `${key} is mounted`).to.exist;
                const res = createRes();
                let nextCalled = false;
                await route.stack[0].handle({ headers: {} }, res, () => {
                    nextCalled = true;
                });
                expect(nextCalled, key).to.equal(false);
                expect(res.statusCode, key).to.equal(401);
                expect(res.body, key).to.deep.equal({ message: 'Unauthorized: No Bearer token provided' });
                expect(route.stack[0].handle.name, key).to.equal('authenticate');
            }
            expect(global.fetch.called).to.equal(false);
        });
    });

    describe('GET /review/applications/counts', () => {
        it('requires applications:review', () => {
            expect(ROUTE_PERMISSIONS['GET /review/applications/counts'])
                .to.deep.equal(['applications:review']);
            expect(ROUTE_PERMISSIONS['GET /review/applications/counts'])
                .to.deep.equal(ROUTE_PERMISSIONS['GET /review/applications']);
        });

        it('is mounted before GET /review/applications/:id', () => {
            const getPaths = [];
            for (const layer of app._router.stack) {
                if (!layer.route || !layer.route.methods.get) {
                    continue;
                }
                getPaths.push(layer.route.path);
            }
            const countsAt = getPaths.indexOf('/review/applications/counts');
            const idAt = getPaths.indexOf('/review/applications/:id');

            expect(countsAt, 'GET /review/applications/counts is mounted').to.be.at.least(0);
            expect(idAt, 'GET /review/applications/:id is mounted').to.be.at.least(0);
            expect(countsAt).to.be.below(idAt);
        });

        it('mounts authenticate, applications:review, reviewDbSession, and listReviewApplicationCounts', () => {
            const routes = listRoutes();
            const list = routes.find((item) => item.key === 'GET /review/applications');
            const counts = routes.find((item) => item.key === 'GET /review/applications/counts');

            expect(counts, 'GET /review/applications/counts is mounted').to.exist;
            expect(counts.stack.map((layer) => layer.handle.name)).to.deep.equal([
                'authenticate',
                'requirePermission',
                'session',
                'listReviewApplicationCounts'
            ]);
            expect(counts.stack.map((layer) => layer.handle.name).slice(0, -1)).to.deep.equal(
                list.stack.map((layer) => layer.handle.name).slice(0, -1)
            );
            expect(counts.stack[1].handle.requiredPermissions).to.deep.equal(['applications:review']);
            expect(counts.stack[2].handle).to.equal(reviewDbSession);
            expect(counts.stack[2].handle).to.not.equal(dbSession);
        });
    });

    describe('POST /exports/full', () => {
        it('requires exports:admin for POST /exports/full', () => {
            expect(ROUTE_PERMISSIONS['POST /exports/full']).to.deep.equal(['exports:admin']);
        });

        it('mounts authenticate, requirePermission, a rate limiter, dbSession, and exportFullData', () => {
            const route = listRoutes().find((item) => item.key === 'POST /exports/full');
            expect(route, 'POST /exports/full is mounted').to.exist;
            const names = route.stack.map((layer) => layer.handle.name);
            expect(names[0]).to.equal('authenticate');
            expect(names[1]).to.equal('requirePermission');
            expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['exports:admin']);
            expect(isRateLimitLayer({ handle: route.stack[2].handle, route: null })).to.equal(true);
            expect(route.stack[3].handle).to.equal(dbSession);
            expect(route.stack[4].handle.name).to.equal('exportFullData');
        });
    });

    describe('help routes', () => {
        const originalDevOverride = process.env.AUTHZ_DEV_OVERRIDE_ROLES;

        beforeEach(() => {
            delete process.env.K_SERVICE;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            Object.assign(process.env, ROLE_ENV);
        });

        afterEach(() => {
            if (originalDevOverride === undefined) {
                delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            } else {
                process.env.AUTHZ_DEV_OVERRIDE_ROLES = originalDevOverride;
            }
        });

        it('mounts the four help routes directly with authenticate then requireAccess', async () => {
            let requireAccess;
            try {
                ({ requireAccess } = await import('../utils/auth.js'));
            } catch (error) {
                expect.fail(`requireAccess is not implemented (${error.message})`);
            }
            expect(requireAccess, 'requireAccess').to.be.a('function');

            for (const key of HELP_ROUTES) {
                const route = listRoutes().find((item) => item.key === key);
                expect(route, `${key} is mounted`).to.exist;
                const names = route.stack.map((layer) => layer.handle.name);
                expect(names[0], key).to.equal('authenticate');
                expect(names[1], key).to.equal('requireAccess');
                expect(route.stack.some((layer) => layer.handle === dbSession), key).to.equal(false);
                expect(route.stack.some((layer) => layer.handle === reviewDbSession), key).to.equal(false);
                expect(PUBLIC_ROUTES.has(key), key).to.equal(false);
            }
        });

        it('mounts aiRateLimiter immediately after requireAccess on POST /help/ask', () => {
            const route = listRoutes().find((item) => item.key === 'POST /help/ask');
            expect(route, 'POST /help/ask is mounted').to.exist;
            const names = route.stack.map((layer) => layer.handle.name);
            expect(names[0]).to.equal('authenticate');
            expect(names[1]).to.equal('requireAccess');
            expect(isRateLimitLayer({ handle: route.stack[2].handle, route: null })).to.equal(true);
            expect(names.at(-1)).to.equal('postHelpAsk');
            expect(route.stack.some((layer) => layer.handle === dbSession)).to.equal(false);
        });

        it('allows every role and rejects a user with no role on all four help routes', () => {
            for (const key of HELP_ROUTES) {
                const route = listRoutes().find((item) => item.key === key);
                expect(route, `${key} is mounted`).to.exist;

                for (const role of ['READ', 'WRITE', 'FULL', 'MEDICAL', 'REVIEW']) {
                    const allowed = invokeGate(route, userFor([role]));
                    expect(allowed.nextCalled, `${role} ${key}`).to.equal(true);
                    expect(allowed.res.statusCode, `${role} ${key}`).to.equal(null);
                }

                const none = invokeGate(route, {
                    authorizationRoles: [],
                    permissions: []
                });
                expect(none.nextCalled, key).to.equal(false);
                expect(none.res.statusCode, key).to.equal(403);
                expect(none.res.body, key).to.deep.equal({
                    message: 'Forbidden: Account not permitted'
                });
            }
        });
    });

    describe('POST /search/interpret', () => {
        it('requires records:read and mounts authenticate, requirePermission, and postSearchInterpret without dbSession', () => {
            expect(ROUTE_PERMISSIONS['POST /search/interpret']).to.deep.equal(['records:read']);
            const route = listRoutes().find((item) => item.key === 'POST /search/interpret');
            expect(route, 'POST /search/interpret is mounted').to.exist;

            const names = route.stack.map((layer) => layer.handle.name);
            expect(names[0]).to.equal('authenticate');
            expect(names[1]).to.equal('requirePermission');
            expect(names.at(-1)).to.equal('postSearchInterpret');
            expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['records:read']);
            expect(route.stack.some((layer) => layer.handle === dbSession || layer.handle === reviewDbSession)).to.equal(false);
        });
    });
});
