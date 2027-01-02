/**
 * OpenAPI path parameter patterns for help routes must match runtime validation
 * and real assets on disk (regression for Swagger UI double-escaped \\. in #250).
 */
import { expect } from 'chai';
import { readdirSync } from 'fs';
import { join } from 'path';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { specs } from '../swagger/swagger.js';

function collectSchemaPatterns(schema, pathLabel, out) {
    if (!schema || typeof schema !== 'object') return;
    if (typeof schema.pattern === 'string') {
        out.push({ pattern: schema.pattern, label: pathLabel });
    }
    for (const [key, value] of Object.entries(schema)) {
        if (key === 'pattern') continue;
        if (value && typeof value === 'object') {
            collectSchemaPatterns(value, `${pathLabel}.${key}`, out);
        }
    }
}

function patternsOnHelpPaths() {
    const found = [];
    for (const [pathKey, methods] of Object.entries(specs.paths ?? {})) {
        if (!pathKey.startsWith('/help')) continue;
        for (const [method, operation] of Object.entries(methods)) {
            if (!operation || typeof operation !== 'object') continue;
            const parameters = operation.parameters ?? [];
            for (const param of parameters) {
                const pattern = param?.schema?.pattern;
                if (typeof pattern === 'string') {
                    found.push({
                        pattern,
                        label: `${method.toUpperCase()} ${pathKey} parameter ${param.name}`
                    });
                }
            }
            for (const [code, response] of Object.entries(operation.responses ?? {})) {
                const content = response?.content ?? {};
                for (const [media, mediaObj] of Object.entries(content)) {
                    collectSchemaPatterns(
                        mediaObj?.schema,
                        `${method.toUpperCase()} ${pathKey} ${code} ${media}`,
                        found
                    );
                }
            }
            if (operation.requestBody?.content) {
                for (const [media, mediaObj] of Object.entries(operation.requestBody.content)) {
                    collectSchemaPatterns(
                        mediaObj?.schema,
                        `${method.toUpperCase()} ${pathKey} requestBody ${media}`,
                        found
                    );
                }
            }
        }
    }
    return found;
}

function patternsInHelpYamlSchemas() {
    const found = [];
    const schemaDir = join(process.cwd(), 'schemas');
    for (const name of ['HelpAskRequest', 'HelpAskResult', 'HelpDoc', 'HelpDocList']) {
        const raw = yaml.load(readFileSync(join(schemaDir, `${name}.yaml`), 'utf8'));
        collectSchemaPatterns(raw, `schemas/${name}.yaml`, found);
    }
    return found;
}

function openApiPatternToRegExp(pattern) {
    return new RegExp(pattern);
}

describe('Help OpenAPI regex patterns', () => {
    const helpAssetFiles = readdirSync(join(process.cwd(), 'docs/help/img'))
        .filter((name) => name.endsWith('.png'));

    const pathPatterns = patternsOnHelpPaths();
    const yamlPatterns = patternsInHelpYamlSchemas();

    it('documents at least one pattern on help paths (GET /help/assets/{file})', () => {
        expect(pathPatterns.map((entry) => entry.label)).to.include(
            'GET /help/assets/{file} parameter file'
        );
    });

    it('has no stray patterns in Help*.yaml schema files', () => {
        expect(yamlPatterns).to.deep.equal([]);
    });

    it('GET /help/assets/{file} pattern accepts every bundled PNG and rejects unsafe names', () => {
        const entry = pathPatterns.find((item) => item.label === 'GET /help/assets/{file} parameter file');
        expect(entry, 'missing file parameter pattern').to.be.an('object');
        const re = openApiPatternToRegExp(entry.pattern);

        for (const filename of helpAssetFiles) {
            expect(re.test(filename), `should accept ${filename}`).to.equal(true);
        }

        for (const bad of ['../x.png', 'A.png', 'x.jpg', 'x_png']) {
            expect(re.test(bad), `should reject ${bad}`).to.equal(false);
        }

        expect(re.test('01-phone-menu.png')).to.equal(true);
    });

    it('every pattern on /help/* OpenAPI operations compiles and has no double-escaped \\\\. before png', () => {
        for (const { pattern, label } of pathPatterns) {
            expect(() => openApiPatternToRegExp(pattern), label).to.not.throw();
            expect(pattern, `${label} pattern must not use literal \\\\.png`).to.not.match(/\\\\\.png/);
        }
    });
});