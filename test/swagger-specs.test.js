import { expect } from 'chai';
import { specs } from '../swagger/swagger.js';
import { ROUTE_PERMISSIONS } from '../utils/permissions.js';

function findUnresolvedLocalRefs(document) {
    const unresolved = [];

    function visit(value, path) {
        if (Array.isArray(value)) {
            value.forEach((entry, index) => visit(entry, `${path}[${index}]`));
            return;
        }
        if (!value || typeof value !== 'object') return;

        if (typeof value.$ref === 'string' && value.$ref.startsWith('#/')) {
            const segments = value.$ref
                .slice(2)
                .split('/')
                .map((segment) => decodeURIComponent(segment)
                    .replace(/~1/g, '/')
                    .replace(/~0/g, '~'));
            let target = document;
            for (const segment of segments) {
                if (!target || typeof target !== 'object' || !Object.hasOwn(target, segment)) {
                    target = undefined;
                    break;
                }
                target = target[segment];
            }
            if (target === undefined) unresolved.push(`${path} -> ${value.$ref}`);
        }

        for (const [key, child] of Object.entries(value)) {
            visit(child, `${path}.${key}`);
        }
    }

    visit(document, '$');
    return unresolved;
}

function expectFourTierWaitlistWording(description, label) {
    expect(description, `${label} description`).to.be.a('string');
    expect(description, label).to.include('WWII');
    expect(description, label).to.include('Korea');
    expect(description, label).to.include('Vietnam');
    expect(description, label).to.match(/application date/i);
    expect(description, label).to.match(/others?\b|everyone else/i);
}

describe('OpenAPI spec generation', () => {
    it('loads a valid OpenAPI 3 document with API metadata', () => {
        expect(specs).to.be.an('object');
        expect(specs.openapi).to.equal('3.0.0');
        expect(specs.info).to.be.an('object');
        expect(specs.info.title).to.be.a('string').and.not.empty;
    });

    it('contains no unresolved local references in the generated OpenAPI document', () => {
        expect(findUnresolvedLocalRefs(specs)).to.deep.equal([]);
    });

    it('loads YAML schema files into components.schemas', () => {
        const schemas = specs.components?.schemas;
        expect(schemas).to.be.an('object');

        for (const name of [
            'Veteran',
            'Guardian',
            'Flight',
            'Error',
            'DocRevision',
            'DocRevisionList',
            'DocDiffChange',
            'DocDiff'
        ]) {
            expect(schemas[name], `missing schema ${name}`).to.be.an('object');
            expect(schemas[name].type).to.equal('object');
        }

        expect(schemas.Error.properties).to.have.property('error');
    });

    it('loads the review application schemas and intake security scheme', () => {
        const schemas = specs.components?.schemas;
        for (const name of [
            'ReviewApplication',
            'ReviewApplicationIntake',
            'ReviewApplicationSummary',
            'ReviewApplicationList',
            'ReviewApplicationStatusUpdate',
            'ReviewApplicationAcceptResult'
        ]) {
            expect(schemas[name], `missing schema ${name}`).to.be.an('object');
            expect(schemas[name].type).to.equal('object');
        }

        expect(schemas.ReviewApplication.properties.app_status.enum).to.deep.equal(
            ['New', 'Hold', 'Accepted', 'Rejected', 'Trash']
        );

        const vetTypes = [
            'WWII',
            'Korea',
            'Vietnam',
            'Cold War',
            'Gulf War',
            'Afghanistan',
            'Iraq',
            'Other'
        ];
        expect(schemas.Veteran.properties.vet_type.enum).to.deep.equal(vetTypes);
        expect(schemas.ReviewApplication.properties.vet_type.enum).to.deep.equal(vetTypes);

        const intakeScheme = specs.components?.securitySchemes?.IntakeIdToken;
        expect(intakeScheme).to.be.an('object');
        expect(intakeScheme.type).to.equal('http');
        expect(intakeScheme.scheme).to.equal('bearer');
    });

    it('documents every review application route with the intake path using IntakeIdToken', () => {
        expect(specs.paths['/review/applications']).to.have.all.keys('get', 'post');
        expect(specs.paths['/review/applications/{id}']).to.have.all.keys('get', 'put');
        expect(specs.paths['/review/applications/{id}/status']).to.have.all.keys('patch');
        expect(specs.paths['/review/applications/{id}/accept']).to.have.all.keys('post');

        const intake = specs.paths['/review/applications'].post;
        expect(intake.security).to.deep.equal([{ IntakeIdToken: [] }]);
        expect(intake.responses).to.include.all.keys('201', '400', '401', '403');

        const accept = specs.paths['/review/applications/{id}/accept'].post;
        expect(accept.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(accept.responses).to.include.all.keys('200', '400', '404', '409', '503');
    });

    it('does not document the removed /user/hasgroup probe', () => {
        expect(specs.paths['/user/hasgroup']).to.equal(undefined);
        const description = specs.components.securitySchemes.GoogleAuth.description;
        expect(description).to.match(/nested/i);
        expect(description).to.match(/AUTHZ_ROLE_FULL_GROUPS/);
        expect(description).to.not.match(/hasgroup/i);
        expect(description).to.not.match(/ALLOWED_GROUP_EMAILS/);
        const scopes = specs.components.securitySchemes.GoogleAuth.flows.implicit.scopes;
        expect(Object.keys(scopes)).to.deep.equal(['openid', 'email', 'profile']);
        expect(scopes).to.not.have.property(
            'https://www.googleapis.com/auth/admin.directory.group.readonly'
        );
    });

    it('parses @swagger JSDoc YAML into real path items', () => {
        expect(specs.paths).to.be.an('object');

        for (const path of ['/veterans', '/guardians', '/flights']) {
            expect(specs.paths[path], `missing path ${path}`).to.be.an('object');
            expect(Object.keys(specs.paths[path]).length).to.be.greaterThan(0);
        }
    });

    it('documents 503 when a database session cannot be established', () => {
        const operations = [
            ['/search', 'get'],
            ['/query', 'post'],
            ['/flights', 'get'],
            ['/flights', 'post'],
            ['/flights/{id}', 'get'],
            ['/flights/{id}/detail', 'get'],
            ['/flights/{id}/assignments', 'get'],
            ['/flights/{id}/assignments', 'post'],
            ['/veterans', 'post'],
            ['/veterans/{id}', 'get'],
            ['/veterans/search', 'get'],
            ['/guardians', 'post'],
            ['/guardians/{id}', 'put'],
            ['/docs', 'post'],
            ['/exports/flight', 'get'],
            ['/waitlist', 'get'],
            ['/recent-activity', 'get'],
            ['/review/applications', 'get'],
            ['/review/applications/{id}/possible-matches', 'get']
        ];

        for (const [path, method] of operations) {
            const operation = specs.paths[path]?.[method];
            expect(operation, `missing ${method.toUpperCase()} ${path}`).to.be.an('object');
            expect(operation.responses, `${method.toUpperCase()} ${path}`).to.have.property('503');
        }

        expect(specs.paths['/search'].get.responses['503'].description).to.match(/session/i);
    });

    it('documents document revision list and diff endpoints', () => {
        const revisions = specs.paths['/docs/{id}/revisions']?.get;
        const diff = specs.paths['/docs/{id}/diff']?.get;

        expect(revisions, 'missing /docs/{id}/revisions').to.be.an('object');
        expect(diff, 'missing /docs/{id}/diff').to.be.an('object');

        expect(revisions.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(diff.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(revisions.responses).to.include.all.keys('200', '401', '403', '404', '503');
        expect(diff.responses).to.include.all.keys('200', '400', '401', '403', '404', '503');

        expect(diff.parameters.map((param) => param.name)).to.include.members(['from', 'to']);
        expect(revisions.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/DocRevisionList');
        expect(diff.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/DocDiff');
    });

    it('documents invalid document ids on routes that validate them', () => {
        const operations = [
            ['/docs/{id}', 'get'],
            ['/docs/{id}', 'put'],
            ['/docs/{id}', 'delete'],
            ['/docs/{id}/revisions', 'get'],
            ['/docs/{id}/diff', 'get'],
            ['/veterans/{id}', 'get'],
            ['/veterans/{id}', 'put'],
            ['/veterans/{id}', 'delete'],
            ['/veterans/{id}/seat', 'patch'],
            ['/veterans/{id}/bus', 'patch'],
            ['/guardians/{id}', 'get'],
            ['/guardians/{id}', 'put'],
            ['/guardians/{id}', 'delete'],
            ['/guardians/{id}/seat', 'patch'],
            ['/guardians/{id}/bus', 'patch'],
            ['/flights/{id}', 'get'],
            ['/flights/{id}', 'put'],
            ['/flights/{id}/detail', 'get'],
            ['/flights/{id}/assignments', 'get'],
            ['/flights/{id}/assignments', 'post'],
            ['/review/applications/{id}', 'get'],
            ['/review/applications/{id}', 'put'],
            ['/review/applications/{id}/status', 'patch'],
            ['/review/applications/{id}/accept', 'post'],
            ['/review/applications/{id}/possible-matches', 'get']
        ];

        for (const [path, method] of operations) {
            const operation = specs.paths[path]?.[method];
            expect(operation, `missing ${method.toUpperCase()} ${path}`).to.be.an('object');
            expect(
                operation.responses?.['400']?.description,
                `${method.toUpperCase()} ${path} 400`
            ).to.include('Invalid document id');
        }
    });

    it('documents generic document writes with an allowlisted type and 400 constraints', () => {
        const schema = specs.components?.schemas?.GenericDocumentWrite;
        expect(schema, 'missing GenericDocumentWrite schema').to.be.an('object');
        expect(schema.required).to.include.members(['_id', 'type']);
        expect(schema.properties.type.enum).to.deep.equal(['Flight', 'Guardian', 'Veteran']);
        expect(schema.description).to.match(/_rev/);
        expect(schema.description).to.match(/_deleted/);
        expect(schema.description).to.match(/design/i);

        const create = specs.paths['/docs']?.post;
        const update = specs.paths['/docs/{id}']?.put;
        const remove = specs.paths['/docs/{id}']?.delete;

        expect(create, 'missing POST /docs').to.be.an('object');
        expect(update, 'missing PUT /docs/{id}').to.be.an('object');
        expect(remove, 'missing DELETE /docs/{id}').to.be.an('object');

        expect(create.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(create.responses).to.include.all.keys('201', '400', '401', '403', '409', '500', '503');
        expect(update.responses).to.include.all.keys('200', '400', '401', '403', '404', '409', '500', '503');
        expect(remove.responses).to.include.all.keys('200', '400', '401', '403', '404', '409', '500', '503');

        expect(create.requestBody.content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/GenericDocumentWrite');
        expect(update.requestBody.content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/GenericDocumentWrite');

        expect(create.responses['400'].description).to.match(/design or system/i);
        expect(create.responses['400'].description).to.match(/type/i);
        expect(create.responses['400'].description).to.include('Invalid document id');
        expect(update.responses['400'].description).to.match(/match the URL id/i);
        expect(update.responses['400'].description).to.match(/design or system/i);
        expect(update.responses['400'].description).to.match(/match the stored document type/i);
        expect(update.responses['400'].description).to.match(/stored document type is not allowed/i);
        expect(update.responses['400'].description).to.match(/validation/i);
        expect(create.responses['409'].description).to.match(/conflict/i);
        expect(remove.responses['400'].description).to.match(/not allowed/i);
    });

    it('documents partial failure when adding veterans to a flight', () => {
        const post = specs.paths['/flights/{id}/assignments']?.post;
        expect(post, 'missing POST /flights/{id}/assignments').to.be.an('object');
        expect(post.responses).to.include.all.keys('200', '409', '500');

        const conflict = post.responses['409'];
        expect(conflict.description).to.match(/conflict/i);
        expect(conflict.description).to.match(/retry/i);
        expect(conflict.description).to.include('Flight is completed; people cannot be added');
        expect(conflict.content['application/json'].schema.oneOf.map((entry) => entry.$ref))
            .to.deep.equal([
                '#/components/schemas/AddVeteransResult',
                '#/components/schemas/Error'
            ]);

        const partial = post.responses['500'];
        expect(partial.description).to.match(/saved/i);
        expect(partial.description).to.match(/failed/i);

        const schema = specs.components?.schemas?.AddVeteransResult;
        expect(schema, 'missing AddVeteransResult schema').to.be.an('object');
        expect(schema.properties.saved.properties).to.have.all.keys('veterans', 'guardians');
        expect(schema.properties.saved.properties.veterans.items.type).to.equal('string');
        expect(schema.properties.failed.items.properties).to.include.all.keys('id', 'type', 'status', 'error');
        expect(schema.properties.failed.items.properties.type.enum).to.deep.equal(['veteran', 'guardian']);
        expect(schema.properties.failed.description).to.match(/id/i);
    });

    it('documents UserPermissions and matches x-required-permission to ROUTE_PERMISSIONS', () => {
        const schema = specs.components?.schemas?.UserPermissions;
        expect(schema, 'missing UserPermissions schema').to.be.an('object');
        expect(schema.type).to.equal('object');
        expect(schema.required).to.include.members([
            'email', 'hasAccess', 'roles', 'permissions', 'evaluatedAt', 'expiresAt'
        ]);
        expect(schema.properties.roles.items.enum).to.deep.equal([
            'READ', 'WRITE', 'FULL', 'MEDICAL', 'REVIEW'
        ]);
        expect(schema.properties.hasAccess.type).to.equal('boolean');

        const permissions = specs.paths['/user/permissions']?.get;
        expect(permissions, 'missing GET /user/permissions').to.be.an('object');
        expect(permissions.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(permissions['x-required-permission']).to.equal(undefined);
        expect(permissions.responses).to.include.all.keys('200', '401', '403', '503');
        expect(permissions.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/UserPermissions');
        expect(JSON.stringify(permissions.responses['200'].headers)).to.match(/no-store/);

        function openApiPath(expressPath) {
            return expressPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
        }

        const documented = new Set();
        for (const [key, required] of Object.entries(ROUTE_PERMISSIONS)) {
            const space = key.indexOf(' ');
            const method = key.slice(0, space).toLowerCase();
            const path = openApiPath(key.slice(space + 1));
            const operation = specs.paths[path]?.[method];
            expect(operation, `missing OpenAPI operation ${key}`).to.be.an('object');
            const extension = operation['x-required-permission'];
            const documentedPermissions = Array.isArray(extension) ? extension : [extension];
            expect(documentedPermissions, key).to.deep.equal([...required]);
            expect(operation.responses, key).to.have.property('403');
            documented.add(`${method.toUpperCase()} ${path}`);
        }

        const publicOperations = new Set([
            'POST /review/applications',
            'GET /user/permissions'
        ]);
        // Help routes use requireAccess, not ROUTE_PERMISSIONS. Mirror HELP_ROUTES
        // in test/route_permissions.test.js, using OpenAPI path parameters.
        const helpOperations = new Set([
            'POST /help/ask',
            'GET /help/docs',
            'GET /help/docs/{slug}',
            'GET /help/assets/{file}'
        ]);
        for (const key of helpOperations) {
            const space = key.indexOf(' ');
            const method = key.slice(0, space).toLowerCase();
            const path = key.slice(space + 1);
            const operation = specs.paths[path]?.[method];
            expect(operation, `missing OpenAPI help operation ${key}`).to.be.an('object');
            expect(operation.security, key).to.deep.equal([{ GoogleAuth: [] }]);
            expect(operation['x-required-permission'], key).to.equal(undefined);
            expect(operation.responses, key).to.have.property('403');
        }
        for (const [path, methods] of Object.entries(specs.paths)) {
            for (const [method, operation] of Object.entries(methods)) {
                if (!operation || typeof operation !== 'object' || !operation.responses) {
                    continue;
                }
                const key = `${method.toUpperCase()} ${path}`;
                if (publicOperations.has(key)) {
                    expect(operation['x-required-permission'], key).to.equal(undefined);
                    continue;
                }
                if (helpOperations.has(key)) {
                    expect(operation['x-required-permission'], key).to.equal(undefined);
                    continue;
                }
                expect(documented.has(key), `OpenAPI operation ${key} is not in ROUTE_PERMISSIONS`).to.equal(true);
            }
        }
    });

    it('documents the flight status utility endpoints', () => {
        const complete = specs.paths['/flights/{id}/complete']?.post;
        const activate = specs.paths['/flights/future-status/activate']?.post;
        expect(complete, 'missing POST /flights/{id}/complete').to.be.an('object');
        expect(activate, 'missing POST /flights/future-status/activate').to.be.an('object');

        expect(complete['x-required-permission']).to.equal('flights:manage');
        expect(activate['x-required-permission']).to.equal('flights:manage');
        expect(complete.responses).to.include.all.keys(
            '200', '207', '400', '401', '403', '404', '409', '500', '503'
        );
        expect(activate.responses).to.include.all.keys('200', '207', '400', '401', '403', '500', '503');
        expect(complete.responses['400'].description).to.include('Invalid document id');

        const result = specs.components?.schemas?.FlightStatusBulkResult;
        expect(result, 'missing FlightStatusBulkResult schema').to.be.an('object');
        expect(result.properties.assignedToFlight.type).to.equal('array');
        expect(result.properties.assignedToFlight.items.type).to.equal('string');
        expect(result.properties.failed.items.properties).to.include.all.keys('id', 'type', 'status', 'error');
        expect(result.properties.failed.items.properties.type.enum).to.include.members([
            'veteran', 'guardian', 'flight'
        ]);

        const request = specs.components?.schemas?.FutureStatusActivateRequest;
        expect(request, 'missing FutureStatusActivateRequest schema').to.be.an('object');
        expect(request.required).to.deep.equal(['status']);
        expect(request.properties.status.pattern).to.equal('^Future-.+');

        expect(complete.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/FlightStatusBulkResult');
        expect(activate.requestBody.content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/FutureStatusActivateRequest');
    });

    it('documents PATCH /veterans/{id}/mail-call-notes like apparel notes', () => {
        const apparel = specs.paths['/veterans/{id}/apparel-notes']?.patch;
        const notes = specs.paths['/veterans/{id}/mail-call-notes']?.patch;
        expect(apparel, 'missing PATCH /veterans/{id}/apparel-notes').to.be.an('object');
        expect(notes, 'missing PATCH /veterans/{id}/mail-call-notes').to.be.an('object');
        expect(notes.tags).to.deep.equal(apparel.tags);
        expect(notes.security).to.deep.equal(apparel.security);
        expect(notes['x-required-permission']).to.equal(apparel['x-required-permission']);
        expect(notes['x-required-permission']).to.equal('records:write');
        expect(notes.parameters).to.deep.equal(apparel.parameters);
        expect(notes.requestBody).to.deep.equal(apparel.requestBody);
        expect(notes.responses).to.deep.equal(apparel.responses);
    });

    it('documents possible matches for an application under review', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const operation = specs.paths['/review/applications/{id}/possible-matches']?.get;
        expect(operation, 'missing GET /review/applications/{id}/possible-matches').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('applications:review');
        expect(operation['x-required-permission']).to.equal(
            specs.paths['/review/applications/{id}'].get['x-required-permission']
        );
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);

        const parameters = operation.parameters || [];
        expect(parameters.filter((parameter) => parameter.in === 'query')).to.deep.equal([]);
        expect(operation.responses).to.include.all.keys('200', '400', '401', '403', '404', '500', '503');
        expect(operation.responses['400'].description).to.include('Invalid document id');

        const schema = specs.components?.schemas?.PossibleMatches;
        const matchSchema = specs.components?.schemas?.PossibleMatch;
        expect(schema, 'missing PossibleMatches schema').to.be.an('object');
        expect(matchSchema, 'missing PossibleMatch schema').to.be.an('object');
        expect(operation.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/PossibleMatches');
        expect(schema.required).to.have.members(['threshold', 'matches']);
        expect(schema.properties.threshold.type).to.equal('integer');
        expect(schema.properties.matches.type).to.equal('array');
        expect(schema.properties.matches.maxItems).to.equal(10);
        expect(schema.properties.matches.items.$ref).to.equal('#/components/schemas/PossibleMatch');
        expect(matchSchema.required).to.have.members([
            'source', 'id', 'type', 'name', 'score', 'reasons', 'crossType'
        ]);
        expect(matchSchema.properties.source.enum).to.deep.equal(['main', 'review']);
        expect(matchSchema.properties.type.enum).to.deep.equal([
            'Veteran', 'Guardian', 'VeteranApp', 'GuardianApp'
        ]);
        expect(matchSchema.properties.score.type).to.equal('integer');
        expect(matchSchema.properties.reasons.type).to.equal('array');
        expect(matchSchema.properties.reasons.items.type).to.equal('string');
        expect(matchSchema.properties.crossType.type).to.equal('boolean');
    });

    it('documents guardian crew and flight-detail crew', () => {
        const crewPositions = [
            '',
            'Bus Captain',
            'Tour Lead',
            'Medical Team',
            'PR',
            'Fly Ahead',
            'Photographer'
        ];
        const guardianCrew = specs.components.schemas.Guardian.properties.crew;
        expect(guardianCrew, 'Guardian.crew').to.be.an('object');
        expect(guardianCrew.type).to.equal('object');
        expect(guardianCrew.properties.crew_position.type).to.equal('string');
        expect(guardianCrew.properties.crew_position.enum).to.deep.equal(crewPositions);
        expect(guardianCrew.properties.crew_position.default).to.equal('');
        expect(guardianCrew.properties.crew_position['x-historyTracked']).to.deep.equal({
            historyArray: 'flight.history',
            displayName: 'crew position'
        });
        expect(guardianCrew.properties.comms_username.type).to.equal('string');
        expect(guardianCrew.properties.comms_username.default).to.equal('');
        expect(guardianCrew.properties.comms_username['x-historyTracked']).to.deep.equal({
            historyArray: 'flight.history',
            displayName: 'comms username'
        });

        const detailCrew = specs.components.schemas.FlightDetailPerson.properties.crew;
        expect(detailCrew, 'FlightDetailPerson.crew').to.be.an('object');
        expect(detailCrew.type).to.equal('object');
        expect(detailCrew.properties.crew_position.type).to.equal('string');
        expect(detailCrew.properties.comms_username.type).to.equal('string');
    });

    it('describes flight assignment selection as WWII, Korea, Vietnam, then others by application date', () => {
        const post = specs.paths['/flights/{id}/assignments']?.post;
        expect(post, 'missing POST /flights/{id}/assignments').to.be.an('object');
        expectFourTierWaitlistWording(post.description, 'POST /flights/{id}/assignments');
    });

    it('describes the veteran waitlist order as WWII, Korea, Vietnam, then others by application date', () => {
        const waitlist = specs.paths['/waitlist']?.get;
        expect(waitlist, 'missing GET /waitlist').to.be.an('object');
        expectFourTierWaitlistWording(waitlist.description, 'GET /waitlist');
    });

    it('documents the report routes, ReportCatalog, ReportResult, and optional Flight.stops', () => {
        const list = specs.paths['/reports']?.get;
        const run = specs.paths['/reports/{id}']?.get;
        expect(list, 'missing GET /reports').to.be.an('object');
        expect(run, 'missing GET /reports/{id}').to.be.an('object');
        expect(list['x-required-permission']).to.equal('exports:read');
        expect(run['x-required-permission']).to.equal('exports:read');
        expect(list.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(run.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(Object.keys(list.responses).sort()).to.deep.equal(['200', '401', '403']);
        expect(Object.keys(run.responses).sort()).to.deep.equal([
            '200', '400', '401', '403', '404', '500', '503'
        ]);

        const flightId = (run.parameters || []).find((parameter) => (
            parameter.in === 'query' && parameter.name === 'flightId'
        ));
        expect(flightId, 'flightId query param').to.be.an('object');
        expect(flightId.required).to.equal(true);
        expect(flightId.schema.type).to.equal('string');
        expect(list.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/ReportCatalog');
        expect(run.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/ReportResult');

        const catalog = specs.components?.schemas?.ReportCatalog;
        const result = specs.components?.schemas?.ReportResult;
        expect(catalog, 'missing ReportCatalog schema').to.be.an('object');
        expect(result, 'missing ReportResult schema').to.be.an('object');
        expect(catalog.type).to.equal('object');
        expect(result.type).to.equal('object');
        expect(catalog.properties.reports.type).to.equal('array');
        expect(catalog.properties.reports.items.properties).to.include.keys('id', 'title', 'params');
        expect(result.properties).to.include.keys('report', 'params', 'warnings', 'sections');
        expect(result.properties.warnings.type).to.equal('array');
        expect(result.properties.warnings.items.type).to.equal('string');
        expect(result.properties.sections.type).to.equal('array');
        expect(result.properties.sections.items.properties).to.include.keys(
            'id', 'title', 'group', 'columns', 'rows'
        );

        const flight = specs.components.schemas.Flight;
        expect(flight.required || []).to.not.include('stops');
        const stops = flight.properties.stops;
        expect(stops, 'Flight.stops').to.be.an('object');
        expect(stops.type).to.equal('object');
        expect(stops.properties.alpha.type).to.equal('array');
        expect(stops.properties.alpha.items.type).to.equal('string');
        expect(stops.properties.bravo.type).to.equal('array');
        expect(stops.properties.bravo.items.type).to.equal('string');
        const description = [
            stops.description,
            stops.properties.alpha?.description,
            stops.properties.bravo?.description
        ].filter(Boolean).join(' ');
        expect(description).to.match(/Tour Lead/);
        expect(description).to.include('$');
    });

    it('documents GET /dashboard in 2.1.0 with Dashboard and records:read', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const operation = specs.paths['/dashboard']?.get;
        expect(operation, 'missing GET /dashboard').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('records:read');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(operation.parameters || []).to.deep.equal([]);
        expect(operation.description).to.match(/medical form/i);
        expect(operation.responses).to.include.all.keys('200', '401', '403', '500', '503');
        expect(operation.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/Dashboard');

        const schema = specs.components?.schemas?.Dashboard;
        expect(schema, 'missing Dashboard schema').to.be.an('object');
        expect(schema.type).to.equal('object');
        expect(schema.required).to.have.members(['generated_at', 'waitlist', 'flights']);
        expect(schema.properties).to.not.have.property('widgets');
        expect(schema.properties.waitlist.required).to.deep.equal(['veterans']);
        expect(schema.properties.waitlist.properties).to.not.have.property('guardians');
        expect(schema.properties.waitlist.properties).to.not.have.property('oldest_application_date');

        const flight = schema.properties.flights.items;
        expect(flight.required).to.have.members([
            'id',
            'name',
            'flight_date',
            'capacity',
            'available_seats',
            'veterans',
            'guardians',
            'crew'
        ]);
        expect(flight.properties.veterans.required).to.have.members([
            'assigned',
            'confirmed',
            'seated',
            'mail_received',
            'medical_form'
        ]);
        expect(flight.properties.guardians.required).to.have.members([
            'assigned',
            'confirmed',
            'seated',
            'training_complete',
            'medical_form'
        ]);
        expect(flight.properties.crew.required).to.have.members([
            'assigned',
            'confirmed',
            'seated',
            'training_complete',
            'medical_form'
        ]);
        for (const bucket of ['veterans', 'guardians', 'crew']) {
            expect(flight.properties[bucket].properties.medical_form).to.deep.equal({
                type: 'integer',
                minimum: 0
            });
        }
        expect(flight.properties.veterans.properties).to.not.have.property('training_complete');
        expect(flight.properties.guardians.properties).to.not.have.property('mail_received');
        expect(flight.properties.crew.properties).to.not.have.property('mail_received');
    });

    it('documents structured search under 2.1.0 with records:read and the three schemas', () => {
        expect(specs.info.version).to.equal('2.4.0');

        function schemaNamed(name) {
            const schema = specs.components?.schemas?.[name];
            expect(schema, `missing schema ${name}`).to.be.an('object');
            expect(schema.type, name).to.equal('object');
            return schema;
        }

        function deref(schema) {
            if (schema && typeof schema.$ref === 'string') {
                const name = schema.$ref.replace('#/components/schemas/', '');
                return specs.components.schemas[name];
            }
            return schema;
        }

        const catalog = specs.paths['/search/catalog']?.get;
        expect(catalog, 'missing GET /search/catalog').to.be.an('object');
        expect(catalog['x-required-permission']).to.equal('records:read');
        expect(catalog.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(catalog.responses).to.include.all.keys('200', '401', '403', '503');
        expect(catalog.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/SearchCatalog');

        const structured = specs.paths['/search/structured']?.post;
        expect(structured, 'missing POST /search/structured').to.be.an('object');
        expect(structured['x-required-permission']).to.equal('records:read');
        expect(structured.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(structured.responses).to.include.all.keys('200', '400', '401', '403', '500', '503');
        expect(structured.requestBody.content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/StructuredSearchRequest');
        expect(structured.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/StructuredSearchResults');

        const catalogSchema = schemaNamed('SearchCatalog');
        expect(catalogSchema.required).to.include.members(['version', 'operatorsByType', 'fields']);

        const requestSchema = schemaNamed('StructuredSearchRequest');
        expect(requestSchema.properties).to.include.keys('types', 'text', 'conditions', 'limit', 'bookmark');
        expect(requestSchema.properties).to.not.have.property('selector');
        expect(requestSchema.properties).to.not.have.property('skip');
        expect(requestSchema.properties).to.not.have.property('update');

        const resultsSchema = schemaNamed('StructuredSearchResults');
        expect(resultsSchema.required).to.include.members(['rows', 'bookmark', 'selector', 'catalogVersion']);
        const rowSchema = deref(deref(resultsSchema.properties?.rows)?.items);
        expect(rowSchema, 'structured search row schema').to.be.an('object');
        expect(rowSchema.properties || {}).to.not.have.property('href');
    });

    it('documents StructuredSearchRequest validation bounds and operator enum', () => {
        const requestSchema = specs.components?.schemas?.StructuredSearchRequest;
        expect(requestSchema.additionalProperties).to.equal(false);
        expect(requestSchema.properties.types.minItems).to.equal(1);
        expect(requestSchema.properties.text.maxLength).to.equal(200);
        expect(requestSchema.properties.conditions.maxItems).to.equal(25);
        expect(requestSchema.properties.bookmark.maxLength).to.equal(2000);
        expect(requestSchema.properties.conditions.items.properties.op.enum).to.have.members([
            'equals', 'starts_with', 'contains', 'wildcard',
            'before', 'after', 'between',
            'is', 'is_not', 'is_empty', 'is_not_empty'
        ]);
    });

    it('documents GET /waitlist as WaitlistResults with filters and row position', () => {
        function findSchemaProperty(node, propertyName, seen = new Set()) {
            if (!node || typeof node !== 'object' || seen.has(node)) {
                return null;
            }
            seen.add(node);
            if (node.properties && Object.prototype.hasOwnProperty.call(node.properties, propertyName)) {
                return node.properties[propertyName];
            }
            for (const value of Object.values(node)) {
                if (Array.isArray(value)) {
                    for (const item of value) {
                        const found = findSchemaProperty(item, propertyName, seen);
                        if (found) {
                            return found;
                        }
                    }
                } else if (value && typeof value === 'object') {
                    const found = findSchemaProperty(value, propertyName, seen);
                    if (found) {
                        return found;
                    }
                }
            }
            return null;
        }

        const operation = specs.paths['/waitlist']?.get;
        expect(operation, 'missing GET /waitlist').to.be.an('object');
        const byName = Object.fromEntries((operation.parameters || []).map((param) => [param.name, param]));

        for (const name of ['type', 'offset', 'limit', 'lastname', 'vet_type', 'group', 'status']) {
            expect(byName[name], `missing query param ${name}`).to.be.an('object');
            expect(byName[name].in).to.equal('query');
        }
        expect(byName.type.required).to.equal(true);
        for (const name of ['lastname', 'vet_type', 'group', 'status']) {
            expect(byName[name].required).to.not.equal(true);
        }

        expect(byName.lastname.description || '').to.match(/prefix/i);
        expect(byName.vet_type.description || '').to.match(/WWII/);
        expect(byName.vet_type.description || '').to.match(/blank|missing/i);
        expect(byName.status.schema.enum).to.deep.equal([
            'Active',
            'Future-Fall',
            'Future-Spring',
            'Future-PostRestriction'
        ]);

        const described = [
            byName.vet_type.description,
            byName.group.description,
            operation.responses['400']?.description
        ].filter(Boolean).join(' ');
        expect(described).to.match(/guardian/i);
        expect(operation.responses['400'].description).to.match(/status/i);

        expect(operation.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/WaitlistResults');

        const schema = specs.components?.schemas?.WaitlistResults;
        expect(schema, 'missing schema WaitlistResults').to.be.an('object');
        expect(schema.type).to.equal('object');
        expect(schema.required).to.include.members(['rows', 'total_rows', 'offset', 'has_more']);
        expect(schema.properties.rows.type).to.equal('array');
        expect(schema.properties.total_rows.type).to.equal('integer');
        expect(schema.properties.offset.type).to.equal('integer');
        expect(schema.properties.has_more.type).to.equal('boolean');

        const rowsJson = JSON.stringify(schema.properties.rows);
        expect(rowsJson).to.include('#/components/schemas/Veteran');
        expect(rowsJson).to.include('#/components/schemas/Guardian');

        const position = findSchemaProperty(schema.properties.rows, 'position');
        expect(position, 'row position').to.be.an('object');
        expect(position.type).to.equal('integer');
        expect(position.minimum).to.equal(1);
    });

    it('documents offset, type, and lastname on GET /review/applications and keeps limit at 1-100', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const operation = specs.paths['/review/applications']?.get;
        expect(operation, 'missing GET /review/applications').to.be.an('object');
        const byName = Object.fromEntries((operation.parameters || []).map((param) => [param.name, param]));

        for (const name of ['status', 'limit', 'offset', 'type', 'lastname']) {
            expect(byName[name], `missing query param ${name}`).to.be.an('object');
            expect(byName[name].in).to.equal('query');
        }

        expect(byName.status.schema.enum).to.deep.equal(['New', 'Hold', 'Accepted', 'Rejected', 'Trash']);
        expect(byName.status.schema.default).to.equal('New');
        expect(byName.limit.schema.type).to.equal('integer');
        expect(byName.limit.schema.minimum).to.equal(1);
        expect(byName.limit.schema.maximum).to.equal(100);
        expect(byName.limit.schema.default).to.equal(25);

        expect(byName.offset.required).to.not.equal(true);
        expect(byName.offset.schema.type).to.equal('integer');
        expect(byName.offset.schema.minimum).to.equal(0);
        expect(byName.offset.schema.maximum).to.equal(10000);
        expect(byName.offset.schema.default).to.equal(0);

        expect(byName.type.required).to.not.equal(true);
        expect(byName.type.schema.enum).to.deep.equal(['VeteranApp', 'GuardianApp']);

        expect(byName.lastname.required).to.not.equal(true);
        expect(byName.lastname.schema.type).to.equal('string');
        expect(byName.lastname.description || '').to.match(/prefix/i);
        expect(byName.lastname.description || '').to.match(/apostrophe|punctuation|period/i);

        expect(operation.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/ReviewApplicationList');
    });

    it('redefines ReviewApplicationList total_rows and offset and adds has_more', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const schema = specs.components?.schemas?.ReviewApplicationList;
        expect(schema, 'missing schema ReviewApplicationList').to.be.an('object');
        expect(schema.properties.rows.items.$ref).to.equal('#/components/schemas/ReviewApplicationSummary');
        expect(schema.required, 'ReviewApplicationList.required').to.be.an('array');
        expect(schema.required).to.include.members(['rows', 'total_rows', 'offset', 'has_more']);
        expect(schema.properties.total_rows.type).to.equal('integer');
        expect(schema.properties.offset.type).to.equal('integer');
        expect(schema.properties.has_more.type).to.equal('boolean');
        expect(schema.properties.total_rows.description).to.equal(
            'Exact number of applications in this status after the type and last-name filters, before paging'
        );
        expect(schema.properties.offset.description).to.equal(
            'Zero-based offset requested by the caller, after clamping to 0-10000'
        );
        expect(schema.properties.has_more.description).to.equal(
            'True when another page of matching applications exists after this one'
        );
    });

    it('documents GET /review/applications/counts with ReviewApplicationCounts', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const operation = specs.paths['/review/applications/counts']?.get;
        expect(operation, 'missing GET /review/applications/counts').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('applications:review');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect((operation.parameters || []).filter((param) => param.in === 'query')).to.deep.equal([]);
        expect(operation.description || '').to.match(/query parameters are ignored/i);
        expect(operation.responses).to.include.all.keys('200', '401', '403', '500', '503');
        expect(operation.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/ReviewApplicationCounts');

        const schema = specs.components?.schemas?.ReviewApplicationCounts;
        expect(schema, 'missing schema ReviewApplicationCounts').to.be.an('object');
        expect(schema.type).to.equal('object');
        expect(schema.required).to.include.members(['counts', 'by_type']);

        const statuses = ['New', 'Hold', 'Accepted', 'Rejected', 'Trash'];
        expect(schema.properties.counts.type).to.equal('object');
        expect(schema.properties.counts.required).to.deep.equal(statuses);
        expect(schema.properties.by_type.type).to.equal('object');
        expect(schema.properties.by_type.required).to.deep.equal(statuses);

        for (const status of statuses) {
            expect(schema.properties.counts.properties[status].type).to.equal('integer');
            expect(schema.properties.counts.properties[status].minimum).to.equal(0);
            const split = schema.properties.by_type.properties[status];
            expect(split.type).to.equal('object');
            expect(split.required).to.deep.equal(['VeteranApp', 'GuardianApp']);
            expect(split.properties.VeteranApp.type).to.equal('integer');
            expect(split.properties.VeteranApp.minimum).to.equal(0);
            expect(split.properties.GuardianApp.type).to.equal('integer');
            expect(split.properties.GuardianApp.minimum).to.equal(0);
        }
    });

    it('documents veterans, guardians, and crew seat counts on GET /flights', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const operation = specs.paths['/flights']?.get;
        expect(operation, 'missing GET /flights').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('records:read');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);

        const content = operation.responses?.['200']?.content?.['application/json'];
        expect(content, 'GET /flights 200 application/json').to.be.an('object');
        const schema = content.schema;
        expect(schema.type).to.equal('array');
        const items = schema.items;
        expect(items.type).to.equal('object');
        expect(items.required).to.include.members([
            '_id',
            'name',
            'flight_date',
            'capacity',
            'completed',
            'veterans',
            'guardians',
            'crew'
        ]);
        expect(items.properties).to.not.have.property('stops');

        for (const field of ['veterans', 'guardians', 'crew']) {
            expect(items.properties[field], `GET /flights item.${field}`).to.deep.include({
                type: 'integer',
                minimum: 0
            });
        }

        const described = [
            operation.description,
            items.properties.veterans?.description,
            items.properties.guardians?.description,
            items.properties.crew?.description
        ].filter(Boolean).join(' ');
        expect(described).to.match(/crew_position/);
        expect(described).to.match(/nofly/i);

        expect(content.example).to.be.an('array').with.lengthOf.at.least(1);
        for (const field of ['veterans', 'guardians', 'crew']) {
            expect(Number.isInteger(content.example[0][field]), `example[0].${field}`).to.equal(true);
        }
    });

    it('documents POST /search/interpret and SearchCatalog.features under 2.3.1 with synthetic examples', () => {
        expect(specs.info.version).to.equal('2.4.0');

        const operation = specs.paths['/search/interpret']?.post;
        expect(operation, 'missing POST /search/interpret').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('records:read');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(operation.responses).to.include.all.keys(
            '200', '400', '401', '403', '404', '422', '429', '502', '503'
        );
        expect(operation.requestBody.content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/SearchInterpretRequest');
        expect(operation.responses['200'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/SearchInterpretResult');

        const catalogSchema = specs.components?.schemas?.SearchCatalog;
        expect(catalogSchema?.properties?.features?.properties?.interpret?.type).to.equal('boolean');

        const reqSchema = specs.components?.schemas?.SearchInterpretRequest;
        expect(reqSchema, 'missing SearchInterpretRequest').to.be.an('object');
        expect(reqSchema.additionalProperties).to.equal(false);
        expect(reqSchema.required).to.include('question');
        expect(reqSchema.properties.question.minLength).to.equal(1);
        expect(reqSchema.properties.question.maxLength).to.equal(500);
        expect(reqSchema.properties.flights.type).to.equal('array');
        expect(reqSchema.properties.flights.maxItems).to.equal(50);

        const resSchema = specs.components?.schemas?.SearchInterpretResult;
        expect(resSchema, 'missing SearchInterpretResult').to.be.an('object');
        expect(resSchema.required).to.include.members([
            'structured', 'explanation', 'dropped', 'catalogVersion'
        ]);
        expect(resSchema.properties.explanation.maxLength).to.equal(300);

        // Enforce synthetic placeholder examples (#249)
        const serialized = JSON.stringify({ operation, reqSchema, resSchema });
        expect(serialized).to.not.match(/SSHF-/);
        expect(serialized).to.not.match(/[0-9a-f]{32}/);
    });

    it('documents POST /exports/full as an exports:admin ZIP download under 2.3.1', () => {
        const operation = specs.paths['/exports/full']?.post;
        expect(operation, 'missing POST /exports/full').to.be.an('object');
        expect(specs.info.version).to.equal('2.4.0');
        expect(operation.tags).to.include('Exports');
        expect(operation['x-required-permission']).to.equal('exports:admin');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(operation.responses).to.include.all.keys(
            '200', '400', '401', '403', '429', '500', '503'
        );
        expect(operation.responses['200'].content['application/zip']).to.be.an('object');
        expect(operation.responses['200'].headers).to.have.property('Content-Disposition');
        expect(operation.responses['200'].headers).to.have.property('X-Export-Id');
        expect(JSON.stringify(operation.responses['200'].headers)).to.match(/no-store/);

        const requestSchema = operation.requestBody?.content?.['application/json']?.schema;
        expect(requestSchema, 'POST /exports/full request body').to.be.an('object');
        expect(requestSchema.properties?.reason?.maxLength).to.equal(500);
        expect(operation.responses['429'].content['application/json'].schema.$ref)
            .to.equal('#/components/schemas/Error');
    });
});
