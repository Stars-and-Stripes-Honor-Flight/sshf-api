/**
 * Help feature discovery and OpenAPI paths (issue #250, plan items 30–31).
 */
import { expect } from 'chai';
import { specs } from '../swagger/swagger.js';
import { getUserPermissions } from '../routes/user.js';
import { createRes, restoreEnv, userFor } from './help_helpers.js';

describe('Help feature discovery and contract', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        restoreEnv(originalEnv);
    });

    it('includes features.help and features.interpret on GET /user/permissions', () => {
        process.env.AI_HELP_ENABLED = 'true';
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'true';
        delete process.env.K_SERVICE;
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';

        const onRes = createRes();
        getUserPermissions({ user: userFor(['READ']) }, onRes);
        expect(onRes.body.features).to.deep.equal({ help: true, interpret: true });
        expect(onRes.headers['cache-control']).to.equal('no-store');

        process.env.AI_HELP_ENABLED = 'false';
        process.env.AI_SEARCH_INTERPRET_ENABLED = 'false';
        const offRes = createRes();
        getUserPermissions({ user: userFor(['READ']) }, offRes);
        expect(offRes.body.features).to.deep.equal({ help: false, interpret: false });
    });

    it('sets features.help false for a roleless user on Cloud Run', () => {
        process.env.AI_HELP_ENABLED = 'true';
        process.env.K_SERVICE = 'sshf-api';
        process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.org';

        const res = createRes();
        getUserPermissions({
            user: {
                email: 'volunteer@example.org',
                authorizationRoles: [],
                permissions: [],
                evaluatedAt: '2026-10-01T15:04:05.000Z',
                expiresAt: '2026-10-01T15:06:05.000Z'
            }
        }, res);
        expect(res.body.hasAccess).to.equal(false);
        expect(res.body.features.help).to.equal(false);
        expect(res.body.features).to.have.property('interpret');
    });

    it('documents the help paths and schemas without requiring the Phase 2 version bump', () => {
        expect(specs.paths['/help/ask']?.post, 'POST /help/ask').to.be.an('object');
        expect(specs.paths['/help/docs']?.get, 'GET /help/docs').to.be.an('object');
        expect(specs.paths['/help/docs/{slug}']?.get, 'GET /help/docs/{slug}').to.be.an('object');
        expect(specs.paths['/help/assets/{file}']?.get, 'GET /help/assets/{file}').to.be.an('object');

        for (const name of ['HelpAskRequest', 'HelpAskResult', 'HelpDoc', 'HelpDocList']) {
            expect(specs.components?.schemas?.[name], `missing schema ${name}`).to.be.an('object');
        }

        const serialized = JSON.stringify({
            ask: specs.paths['/help/ask'],
            docs: specs.paths['/help/docs'],
            schemas: {
                HelpAskRequest: specs.components?.schemas?.HelpAskRequest,
                HelpAskResult: specs.components?.schemas?.HelpAskResult
            }
        });
        expect(serialized).to.not.match(/[0-9]{3}-[0-9]{2}-[0-9]{4}/);
        expect(serialized).to.not.include('@starsandstripeshonorflight.org');
    });
});
