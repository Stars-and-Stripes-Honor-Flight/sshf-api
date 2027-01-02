/**
 * requireAccess gate for help routes (issue #250, plan items 33–35).
 *
 * utils/auth.js exports:
 * - requireAccess()
 */
import { expect } from 'chai';
import { loadModule, restoreEnv, userFor, createRes } from './help_helpers.js';

async function loadRequireAccess() {
    const mod = await loadModule('../utils/auth.js', 'utils/auth.js');
    expect(mod.requireAccess, 'requireAccess').to.be.a('function');
    return mod.requireAccess;
}

describe('requireAccess', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        restoreEnv(originalEnv);
    });

    beforeEach(() => {
        delete process.env.K_SERVICE;
        delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';
        process.env.AUTHZ_ROLE_WRITE_GROUPS = 'write-group@example.org';
        process.env.AUTHZ_ROLE_FULL_GROUPS = 'full-group@example.org';
        process.env.AUTHZ_ROLE_MEDICAL_GROUPS = 'medical-group@example.org';
        process.env.AUTHZ_ROLE_REVIEW_GROUPS = 'review-group@example.org';
    });

    it('allows READ, WRITE, FULL, MEDICAL, and REVIEW', async () => {
        const requireAccess = await loadRequireAccess();
        for (const role of ['READ', 'WRITE', 'FULL', 'MEDICAL', 'REVIEW']) {
            const res = createRes();
            let nextCalled = false;
            requireAccess()({ user: userFor([role]) }, res, () => {
                nextCalled = true;
            });
            expect(nextCalled, role).to.equal(true);
            expect(res.statusCode, role).to.equal(null);
        }
    });

    it('returns 403 on Cloud Run for a signed-in user with no permissions', async () => {
        const requireAccess = await loadRequireAccess();
        process.env.K_SERVICE = 'sshf-api';
        const res = createRes();
        let nextCalled = false;
        requireAccess()(
            { user: { authorizationRoles: [], permissions: [] } },
            res,
            () => { nextCalled = true; }
        );
        expect(nextCalled).to.equal(false);
        expect(res.statusCode).to.equal(403);
        expect(res.body).to.deep.equal({ message: 'Forbidden: Account not permitted' });
    });

    it('fails closed on Cloud Run even when no role groups are configured', async () => {
        const requireAccess = await loadRequireAccess();
        for (const key of Object.keys(process.env)) {
            if (key.startsWith('AUTHZ_ROLE_')) {
                delete process.env[key];
            }
        }
        process.env.K_SERVICE = 'sshf-api';
        const res = createRes();
        let nextCalled = false;
        requireAccess()(
            { user: { permissions: [] } },
            res,
            () => { nextCalled = true; }
        );
        expect(nextCalled).to.equal(false);
        expect(res.statusCode).to.equal(403);
        expect(res.body).to.deep.equal({ message: 'Forbidden: Account not permitted' });
    });

    it('leaves the gate open off Cloud Run when no role groups and no dev override are configured', async () => {
        const requireAccess = await loadRequireAccess();
        delete process.env.K_SERVICE;
        delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
        for (const key of Object.keys(process.env)) {
            if (key.startsWith('AUTHZ_ROLE_')) {
                delete process.env[key];
            }
        }
        const res = createRes();
        let nextCalled = false;
        requireAccess()(
            { user: { permissions: [] } },
            res,
            () => { nextCalled = true; }
        );
        expect(nextCalled).to.equal(true);
        expect(res.statusCode).to.equal(null);
    });

    it('returns 403 off Cloud Run when role groups or a dev override are configured and the user has no permissions', async () => {
        const requireAccess = await loadRequireAccess();
        delete process.env.K_SERVICE;

        const grouped = createRes();
        let groupedNext = false;
        requireAccess()(
            { user: { authorizationRoles: [], permissions: [] } },
            grouped,
            () => { groupedNext = true; }
        );
        expect(groupedNext).to.equal(false);
        expect(grouped.statusCode).to.equal(403);

        for (const key of Object.keys(process.env)) {
            if (key.startsWith('AUTHZ_ROLE_')) {
                delete process.env[key];
            }
        }
        process.env.AUTHZ_DEV_OVERRIDE_ROLES = 'READ';
        const override = createRes();
        let overrideNext = false;
        requireAccess()(
            { user: { authorizationRoles: [], permissions: [] } },
            override,
            () => { overrideNext = true; }
        );
        expect(overrideNext).to.equal(false);
        expect(override.statusCode).to.equal(403);
    });
});
