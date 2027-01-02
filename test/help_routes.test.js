/**
 * Help UI route allowlist and permission filtering (issue #250 review).
 *
 * utils/help_routes.js exports:
 * - HELP_ROUTES
 * - helpRoutesForUser(permissions)
 * - userMayOpenHelpRoute(route, permissions)
 */
import { expect } from 'chai';
import { ROUTE_PERMISSIONS, permissionsForRoles } from '../utils/permissions.js';
import { loadModule, restoreEnv } from './help_helpers.js';

async function loadHelpRoutesUtil() {
    const mod = await loadModule('../utils/help_routes.js', 'utils/help_routes.js');
    expect(mod.HELP_ROUTES, 'HELP_ROUTES').to.be.an('array');
    expect(mod.helpRoutesForUser, 'helpRoutesForUser').to.be.a('function');
    expect(mod.userMayOpenHelpRoute, 'userMayOpenHelpRoute').to.be.a('function');
    return mod;
}

function routeIds(routes) {
    return routes.map((entry) => entry.route);
}

function clearAuthzEnv() {
    delete process.env.K_SERVICE;
    delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
    for (const key of Object.keys(process.env)) {
        if (key.startsWith('AUTHZ_ROLE_')) {
            delete process.env[key];
        }
    }
}

describe('Help route allowlist', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        restoreEnv(originalEnv);
    });

    it('maps /query to records:read, matching POST /query', async () => {
        const { HELP_ROUTES } = await loadHelpRoutesUtil();
        const query = HELP_ROUTES.find((entry) => entry.route === '/query');
        expect(query, '/query').to.exist;
        expect(query.permission).to.equal('records:read');
        expect(ROUTE_PERMISSIONS['POST /query']).to.deep.equal(['records:read']);
    });

    it('hides /query from a caller who holds exports:read but not records:read', async () => {
        const { helpRoutesForUser, userMayOpenHelpRoute } = await loadHelpRoutesUtil();
        process.env.K_SERVICE = 'sshf-api';
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';

        expect(userMayOpenHelpRoute('/query', ['exports:read'])).to.equal(false);
        expect(routeIds(helpRoutesForUser(['exports:read']))).to.not.include('/query');
        expect(userMayOpenHelpRoute('/query', ['records:read'])).to.equal(true);
        expect(routeIds(helpRoutesForUser(['records:read']))).to.include('/query');
    });

    it('fails closed for empty permissions when the local authorization gate is closed', async () => {
        const { helpRoutesForUser, userMayOpenHelpRoute } = await loadHelpRoutesUtil();
        process.env.K_SERVICE = 'sshf-api';
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';

        expect(helpRoutesForUser([])).to.deep.equal([]);
        expect(helpRoutesForUser(undefined)).to.deep.equal([]);
        expect(userMayOpenHelpRoute('/review/applications', [])).to.equal(false);
        expect(userMayOpenHelpRoute('/dashboard', [])).to.equal(false);
        expect(userMayOpenHelpRoute('/help', [])).to.equal(false);
    });

    it('opens every allowlisted route for empty permissions only when the local gate is open', async () => {
        const { HELP_ROUTES, helpRoutesForUser, userMayOpenHelpRoute } = await loadHelpRoutesUtil();
        clearAuthzEnv();

        expect(routeIds(helpRoutesForUser([]))).to.deep.equal(HELP_ROUTES.map((entry) => entry.route));
        expect(userMayOpenHelpRoute('/review/applications', [])).to.equal(true);
        expect(userMayOpenHelpRoute('/help', [])).to.equal(true);
    });

    it('lets READ open /query and hides /review/applications', async () => {
        const { helpRoutesForUser, userMayOpenHelpRoute } = await loadHelpRoutesUtil();
        process.env.K_SERVICE = 'sshf-api';
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';
        const permissions = permissionsForRoles(['READ']);

        expect(userMayOpenHelpRoute('/query', permissions)).to.equal(true);
        expect(userMayOpenHelpRoute('/review/applications', permissions)).to.equal(false);
        expect(routeIds(helpRoutesForUser(permissions))).to.include('/query');
        expect(routeIds(helpRoutesForUser(permissions))).to.not.include('/review/applications');
    });
});
