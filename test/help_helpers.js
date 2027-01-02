/**
 * Shared helpers for AI help Phase 1 tests (issue #250).
 * Fixture docs are synthetic and contain no personal data.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import sinon from 'sinon';
import { permissionsForRoles } from '../utils/permissions.js';

const helpersDir = path.dirname(fileURLToPath(import.meta.url));

export const HELP_FIXTURE_DIR = path.join(helpersDir, 'fixtures', 'help-docs');
export const HELP_INVALID_FIXTURE_ROOT = path.join(helpersDir, 'fixtures', 'help-docs-invalid');
export const REAL_HELP_DOCS_DIR = path.join(helpersDir, '..', 'docs', 'help');

export const HELP_ROUTE_KEYS = Object.freeze([
    'POST /help/ask',
    'GET /help/docs',
    'GET /help/docs/:slug',
    'GET /help/assets/:file'
]);

export const ROLE_ENV = Object.freeze({
    AUTHZ_ROLE_READ_GROUPS: 'read-group@example.org',
    AUTHZ_ROLE_WRITE_GROUPS: 'write-group@example.org',
    AUTHZ_ROLE_FULL_GROUPS: 'full-group@example.org',
    AUTHZ_ROLE_MEDICAL_GROUPS: 'medical-group@example.org',
    AUTHZ_ROLE_REVIEW_GROUPS: 'review-group@example.org'
});

export async function loadModule(specifier, label = specifier) {
    try {
        return await import(specifier);
    } catch (error) {
        expect.fail(`${label} is not implemented (${error.message})`);
    }
}

export function createRes() {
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
            this.headers[String(name).toLowerCase()] = value;
            return this;
        },
        send(payload) {
            this.body = payload;
            return this;
        },
        type() {
            return this;
        }
    };
}

export function userFor(roleIds, extras = {}) {
    return {
        email: extras.email ?? 'volunteer@example.org',
        name: extras.name ?? 'Sample Volunteer',
        authorizationRoles: [...roleIds],
        permissions: permissionsForRoles(roleIds)
    };
}

export function createReq({ body, user, params, query } = {}) {
    return {
        body: body ?? {},
        user: user ?? userFor(['READ']),
        params: params ?? {},
        query: query ?? {},
        headers: {}
    };
}

export function vertexHelpResult(parsed, usage = {}) {
    return {
        parsed,
        usage: {
            promptTokens: 1200,
            outputTokens: 80,
            thoughtsTokens: 0,
            totalTokens: 1280,
            cachedTokens: 0,
            ...usage
        },
        model: 'gemini-3.1-flash-lite',
        location: 'global'
    };
}

export function defaultHelpAnswer(overrides = {}) {
    return {
        answer: 'Open the flight, choose View, then Training.',
        answered: true,
        sources: ['flights-and-roster#training-check-in'],
        links: ['/search-flights'],
        ...overrides
    };
}

export function restoreEnv(originalEnv) {
    for (const key of Object.keys(process.env)) {
        if (!(key in originalEnv)) {
            delete process.env[key];
        }
    }
    for (const [key, value] of Object.entries(originalEnv)) {
        process.env[key] = value;
    }
}

export function stubProcessExit() {
    return sinon.stub(process, 'exit').callsFake((code) => {
        const error = new Error(`process.exit(${code})`);
        error.code = code;
        throw error;
    });
}
