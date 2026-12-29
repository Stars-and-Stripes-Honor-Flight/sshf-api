/**
 * OpenAPI for GET /search paging (issues #205 and #70).
 *
 * Version stays 2.2.0. These tests fail until SearchResults, SearchResult,
 * SearchRequest, and the GET /search block document offset, type, has_more,
 * exact totals, and the phone match fields. POST /search/structured is out
 * of scope and must not gain has_more from this work.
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

describe('GET /search OpenAPI paging', () => {
    it('keeps the API version at 2.2.0', () => {
        const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));

        expect(packageJson.version).to.equal('2.2.0');
        expect(specs.info.version).to.equal('2.2.0');
    });

    it('does not add has_more to structured search results', () => {
        const structured = specs.components?.schemas?.StructuredSearchResults;
        expect(structured, 'StructuredSearchResults').to.be.an('object');
        expect(structured.properties || {}).to.not.have.property('has_more');
    });

    it('documents offset, type, and a case-insensitive last-name prefix on GET /search', () => {
        const operation = specs.paths['/search']?.get;
        expect(operation, 'GET /search').to.be.an('object');
        expect(operation['x-required-permission']).to.equal('records:read');
        expect(operation.security).to.deep.equal([{ GoogleAuth: [] }]);
        expect(operation.responses).to.include.keys('200', '400', '401', '403', '500', '503');

        const offset = param(operation, 'offset');
        expect(offset, 'offset parameter').to.be.an('object');
        expect(offset.schema.type).to.equal('integer');
        expect(offset.schema.default).to.equal(0);
        expect(offset.schema.minimum).to.equal(0);
        expect(offset.schema.maximum).to.equal(10000);

        const type = param(operation, 'type');
        expect(type, 'type parameter').to.be.an('object');
        expect(type.schema.enum).to.deep.equal(['Veteran', 'Guardian']);
        expect(type.required).to.not.equal(true);

        const lastname = param(operation, 'lastname');
        expect(lastname.description).to.match(/case-insensitive/i);
        expect(lastname.description).to.match(/starts with/i);
        expect(lastname.description).to.not.match(/case is unchanged/i);

        const limit = param(operation, 'limit');
        expect(limit.schema.maximum).to.equal(100);
        expect(limit.schema.default).to.equal(25);

        const example = operation.responses['200'].content['application/json'].example;
        expect(example).to.have.property('has_more');
        expect(example).to.have.property('offset');
        expect(example).to.have.property('total_rows');
    });

    it('redefines SearchResults totals and documents the phone match fields', () => {
        const results = specs.components?.schemas?.SearchResults;
        expect(results, 'SearchResults').to.be.an('object');
        expect(results.properties.has_more, 'has_more').to.be.an('object');
        expect(results.properties.has_more.type).to.equal('boolean');
        expect(results.required, 'SearchResults.required').to.be.an('array');
        expect(results.required).to.include.members(['total_rows', 'offset', 'has_more', 'rows']);
        expect(results.properties.total_rows.description).to.match(/exact/i);
        expect(results.properties.total_rows.description).to.match(/filter/i);
        expect(results.properties.offset.description).to.match(/10000/);
        expect(results.properties.offset.description).to.match(/request|caller/i);

        const result = specs.components?.schemas?.SearchResult;
        expect(result, 'SearchResult').to.be.an('object');
        expect(result.properties.matched_phone, 'matched_phone').to.be.an('object');
        expect(result.properties.matched_phone.type).to.equal('string');
        expect(result.properties.matched_phone.description).to.match(/match/i);
        expect(result.properties.matched_phone_type.enum).to.deep.equal(['day', 'evening', 'mobile']);
        expect(result.required || []).to.not.include('matched_phone');
        expect(result.required || []).to.not.include('matched_phone_type');

        const request = specs.components?.schemas?.SearchRequest;
        expect(request, 'SearchRequest').to.be.an('object');
        expect(request.properties.offset.schema?.type || request.properties.offset.type).to.equal('integer');
        expect(request.properties.offset.default ?? request.properties.offset.schema?.default).to.equal(0);
        expect(request.properties.type.enum).to.deep.equal(['Veteran', 'Guardian']);
        expect(request.required || []).to.not.include('type');
        expect(request.properties.lastname.description).to.match(/case-insensitive/i);
        expect(request.properties.lastname.description).to.match(/starts with/i);
        expect(request.properties.lastname.description).to.not.match(/case is unchanged/i);
    });

    it('documents the 1000 per-read phone fetch limit on GET /search', () => {
        const operation = specs.paths['/search']?.get;
        expect(operation, 'GET /search').to.be.an('object');
        expect(operation.description).to.match(/phone/i);
        expect(operation.description).to.match(/\b1000\b/);
    });
});
