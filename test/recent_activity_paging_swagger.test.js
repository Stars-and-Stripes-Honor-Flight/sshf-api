/**
 * OpenAPI for GET /recent-activity paging and filters (issue #207).
 *
 * Version stays 2.2.0. These tests fail until RecentActivityList is
 * registered and the GET /recent-activity block documents lastname,
 * recby, from, to, and the envelope. The example uses fictional names.
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { specs } from '../swagger/swagger.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function param(operation, name) {
    return (operation.parameters || []).find((entry) => entry.name === name);
}

describe('GET /recent-activity OpenAPI paging', () => {
    it('registers RecentActivityList and keeps version 2.2.0', () => {
        const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
        expect(packageJson.version).to.equal('2.2.0');
        expect(specs.info.version).to.equal('2.2.0');

        const list = specs.components?.schemas?.RecentActivityList;
        expect(list, 'RecentActivityList').to.be.an('object');
        expect(list.type).to.equal('object');
        expect(list.required).to.include.members(['rows', 'total_rows', 'offset', 'has_more']);
        expect(list.properties.rows.type).to.equal('array');
        expect(list.properties.rows.items.$ref).to.equal('#/components/schemas/RecentActivityEntry');
        expect(list.properties.total_rows.type).to.equal('integer');
        expect(list.properties.total_rows.description).to.match(/exact/i);
        expect(list.properties.total_rows.description).to.match(/filter/i);
        expect(list.properties.offset.type).to.equal('integer');
        expect(list.properties.offset.description).to.match(/request|caller|echo/i);
        expect(list.properties.has_more.type).to.equal('boolean');

        const entry = specs.components?.schemas?.RecentActivityEntry;
        expect(entry, 'RecentActivityEntry').to.be.an('object');
        expect(entry.required || []).to.not.include('last');
    });

    it('documents lastname, recby, from, and to on GET /recent-activity', () => {
        const operation = specs.paths['/recent-activity']?.get;
        expect(operation, 'GET /recent-activity').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('records:read');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(operation.responses).to.include.keys('200', '400', '401', '403', '500', '503');

        const type = param(operation, 'type');
        expect(type.required).to.equal(true);
        expect(type.schema.enum).to.deep.equal(['modified', 'added', 'call', 'flight', 'pairing']);

        const limit = param(operation, 'limit');
        expect(limit.schema.minimum).to.equal(1);
        expect(limit.schema.maximum).to.equal(100);
        expect(limit.schema.default).to.equal(20);

        const offset = param(operation, 'offset');
        expect(offset.schema.minimum).to.equal(0);
        expect(offset.schema.maximum).to.equal(10000);
        expect(offset.schema.default).to.equal(0);

        const lastname = param(operation, 'lastname');
        expect(lastname, 'lastname parameter').to.be.an('object');
        expect(lastname.required).to.not.equal(true);
        expect(lastname.schema.type).to.equal('string');
        expect(lastname.description).to.match(/case-insensitive/i);
        expect(lastname.description).to.match(/start/i);
        expect(lastname.description).to.match(/apostrophe|'/i);
        expect(lastname.description).to.match(/period|\./i);
        expect(lastname.description).to.match(/space/i);

        const recby = param(operation, 'recby');
        expect(recby, 'recby parameter').to.be.an('object');
        expect(recby.required).to.not.equal(true);
        expect(recby.schema.type).to.equal('string');
        expect(recby.description).to.match(/case-insensitive/i);
        expect(recby.description).to.match(/contain/i);

        for (const name of ['from', 'to']) {
            const bound = param(operation, name);
            expect(bound, `${name} parameter`).to.be.an('object');
            expect(bound.required).to.not.equal(true);
            expect(bound.schema.type).to.equal('string');
            expect(bound.description).to.match(/inclusive/i);
            expect(bound.description).to.match(/UTC/);
            expect(bound.description).to.match(/YYYY-MM-DD/);
        }

        expect(operation.responses['400'].description).to.match(/type/i);
        expect(operation.responses['400'].description).to.match(/from/i);
        expect(operation.responses['400'].description).to.match(/to/i);
    });

    it('returns the list envelope and uses a fictional example', () => {
        const operation = specs.paths['/recent-activity']?.get;
        const schema = operation?.responses?.['200']?.content?.['application/json']?.schema;
        expect(schema, '200 schema').to.be.an('object');
        expect(schema.$ref).to.equal('#/components/schemas/RecentActivityList');
        expect(schema.type).to.equal(undefined);

        const example = operation.responses['200'].content['application/json'].example;
        expect(example, 'example').to.be.an('object');
        expect(example.rows).to.be.an('array').with.lengthOf.at.least(1);
        expect(example.total_rows).to.be.a('number');
        expect(example.offset).to.be.a('number');
        expect(example.has_more).to.be.a('boolean');
        expect(example.rows[0].name).to.match(/Sampleton/);
        expect(example.rows[0].city).to.match(/Faketown/);
        expect(example.rows[0].recby).to.match(/Editor|Clerk/);
        expect(JSON.stringify(example)).to.not.match(/Manaspas|Schmechel|Schnelberger/);
        expect(example.rows[0]).to.not.have.property('last');
    });
});
