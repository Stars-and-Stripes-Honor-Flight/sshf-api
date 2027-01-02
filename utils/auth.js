/**
 * Access-token authorization helpers.
 *
 * Phase 3 enforces per-route permissions with requirePermission.
 * authorize remains the FULL-only helper and is no longer the data-route
 * gate. AUTHZ_ROLE_FULL_GROUPS is the only FULL source.
 *
 * The API receives an opaque Google OAuth2 access token as a Bearer token.
 * A valid Google token is not sufficient: it must have been issued for THIS
 * application's OAuth client. Optionally, an allow-list of email domains 
 * provides defense in depth on top of the OAuth client's org-internal consent restriction.
 */

import {
    cloudRunAuthorizationProblems,
    describeDevOverride,
    getFullAccessGroupEmails,
    listConfiguredGroupEntries
} from './permissions.js';

/** Token was not issued for one of this application's OAuth clients. */
export class TokenAudienceError extends Error {
    constructor(message) {
        super(message);
        this.name = 'TokenAudienceError';
    }
}

/** Token is valid and for this app, but the account is not permitted. */
export class DomainNotAllowedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'DomainNotAllowedError';
    }
}

/** Token is valid and for this app, but the user is not in an allowed Workspace group. */
export class GroupNotAllowedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'GroupNotAllowedError';
    }
}

function parseList(raw) {
    if (!raw || raw.trim() === '') {
        return [];
    }
    return raw
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
}

/**
 * OAuth client IDs whose tokens this API accepts. Prefers ALLOWED_CLIENT_IDS
 * (comma-separated) and falls back to the single GOOGLE_CLIENT_ID.
 */
export function getAllowedClientIds(env = process.env) {
    const explicit = env.ALLOWED_CLIENT_IDS;
    if (explicit && explicit.trim() !== '') {
        return parseList(explicit);
    }
    return parseList(env.GOOGLE_CLIENT_ID);
}

/**
 * Email domains permitted to access the API. Empty (the default) disables the
 * domain check, leaving audience validation as the sole gate.
 */
export function getAllowedEmailDomains(env = process.env) {
    return parseList(env.ALLOWED_EMAIL_DOMAINS).map((domain) => domain.toLowerCase());
}

/**
 * Cloud Run sets K_SERVICE to the service name. Local development does not.
 */
export function isRunningOnCloudRun(env = process.env) {
    return typeof env.K_SERVICE === 'string' && env.K_SERVICE.trim() !== '';
}

/**
 * Deployed Cloud Run revisions must configure AUTHZ_ROLE_FULL_GROUPS.
 * An empty FULL list would
 * otherwise accept any access token minted for the public OAuth client.
 * Unknown role variables and malformed group emails also fail startup.
 * Local development without K_SERVICE may omit the list.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @throws {GroupNotAllowedError} when Cloud Run authorization config is invalid
 */
export function assertGroupAuthorizationConfigured(env = process.env) {
    const problems = cloudRunAuthorizationProblems(env);
    if (problems.length > 0) {
        throw new GroupNotAllowedError(problems.join('; '));
    }
}

function isEmailVerified(value) {
    // Google's tokeninfo response may deliver this as a boolean or the
    // string "true"; treat both as verified.
    return value === true || value === 'true';
}

/**
 * Validate the security-relevant claims of an introspected access token.
 *
 * @param {{aud?: string, email?: string, emailVerified?: boolean|string}} claims
 * @param {{allowedClientIds?: string[], allowedEmailDomains?: string[]}} [options]
 * @throws {TokenAudienceError} when the token was not issued for this app
 * @throws {DomainNotAllowedError} when the account email is not permitted
 */
export function assertValidTokenClaims(claims = {}, options = {}) {
    const allowedClientIds = options.allowedClientIds ?? getAllowedClientIds();
    const allowedEmailDomains = options.allowedEmailDomains ?? getAllowedEmailDomains();

    if (allowedClientIds.length === 0) {
        throw new TokenAudienceError('No allowed OAuth client IDs are configured');
    }

    if (!claims.aud || !allowedClientIds.includes(claims.aud)) {
        throw new TokenAudienceError('Access token was not issued for this application');
    }

    if (allowedEmailDomains.length > 0) {
        const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
        if (!email || !isEmailVerified(claims.emailVerified)) {
            throw new DomainNotAllowedError('A verified account email is required');
        }
        const domain = email.split('@')[1];
        if (!domain || !allowedEmailDomains.includes(domain)) {
            throw new DomainNotAllowedError('Account email domain is not permitted');
        }
    }
}

/**
 * Require the authenticated user to belong to at least one configured
 * Workspace group. When the allow-list is empty the check is disabled off
 * Cloud Run. On Cloud Run an empty list fails closed.
 *
 * @param {Array<{email?: string}>|undefined|null} roles
 * @param {{allowedGroupEmails?: string[], env?: NodeJS.ProcessEnv}} [options]
 * @throws {GroupNotAllowedError} when the user is not in an allowed group,
 *   or when Cloud Run has no group allow-list
 */
export function assertUserInAllowedGroups(roles, options = {}) {
    const env = options.env ?? process.env;
    const allowedGroupEmails = options.allowedGroupEmails ?? getFullAccessGroupEmails(env);

    if (allowedGroupEmails.length === 0) {
        assertGroupAuthorizationConfigured(env);
        return;
    }

    const userEmails = (Array.isArray(roles) ? roles : [])
        .map((role) => (typeof role?.email === 'string' ? role.email.toLowerCase() : ''))
        .filter((email) => email.length > 0);

    const isMember = userEmails.some((email) => allowedGroupEmails.includes(email));
    if (!isMember) {
        throw new GroupNotAllowedError('Account is not a member of an allowed group');
    }
}

/**
 * Express middleware: enforce FULL membership against req.user.roles.
 * Data routes use requirePermission instead. This helper remains for the
 * FULL-group check and its existing tests.
 */
export function authorize(req, res, next) {
    try {
        assertUserInAllowedGroups(req.user?.roles);
        next();
    } catch (error) {
        if (error instanceof GroupNotAllowedError) {
            return res.status(403).json({ message: 'Forbidden: Account not permitted' });
        }
        throw error;
    }
}

/**
 * Require every listed permission. Runs after authenticate.
 *
 * A signed-in user with no permissions gets the existing account-not-permitted
 * body. A user who holds some other permission gets requiredPermission for the
 * first missing one. Off Cloud Run, when no role groups and no
 * AUTHZ_DEV_OVERRIDE_ROLES are configured, the check is skipped so local
 * CouchDB testing still works. A local override is enforced. On Cloud Run the
 * check fails closed and the override is never honored.
 *
 * @param {...string} permissions
 */
/**
 * True when local development skips permission gates (matches requirePermission).
 * @param {NodeJS.ProcessEnv} [env]
 */
export function isLocalAuthorizationGateOpen(env = process.env) {
    return !isRunningOnCloudRun(env)
        && listConfiguredGroupEntries(env).length === 0
        && !describeDevOverride(env).configured;
}

/**
 * Require at least one effective permission (hasAccess), except the local-dev gate.
 */
export function requireAccess() {
    function requireAccess(req, res, next) {
        if (isLocalAuthorizationGateOpen()) {
            return next();
        }
        const held = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
        if (held.length > 0) {
            return next();
        }
        return res.status(403).json({ message: 'Forbidden: Account not permitted' });
    }
    return requireAccess;
}

export function requirePermission(...permissions) {
    const requiredPermissions = Object.freeze([...permissions]);

    function requirePermission(req, res, next) {
        if (isLocalAuthorizationGateOpen()) {
            return next();
        }

        const heldList = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
        const held = new Set(heldList);
        const missing = requiredPermissions.find((permission) => !held.has(permission));
        if (!missing) {
            return next();
        }
        if (held.size === 0) {
            return res.status(403).json({ message: 'Forbidden: Account not permitted' });
        }
        return res.status(403).json({
            message: `Forbidden: requires permission ${missing}`,
            requiredPermission: missing
        });
    }

    requirePermission.requiredPermissions = requiredPermissions;
    return requirePermission;
}
