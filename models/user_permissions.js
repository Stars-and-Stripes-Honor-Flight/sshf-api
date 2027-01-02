import { isLocalAuthorizationGateOpen } from '../utils/auth.js';

/**
 * Wingman feature flags for GET /user/permissions.
 * @param {object} user
 * @param {NodeJS.ProcessEnv} [env]
 */
export function buildUserFeatureFlags(user, env = process.env) {
    const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
    const helpEnabled = env.AI_HELP_ENABLED === 'true';
    const help = helpEnabled && (permissions.length > 0 || isLocalAuthorizationGateOpen(env));
    return {
        help,
        interpret: env.AI_SEARCH_INTERPRET_ENABLED === 'true'
    };
}

/**
 * Serializer for GET /user/permissions.
 *
 * roles are the role ids granted directly by group membership. Inherited
 * roles are not listed. permissions is the effective union, including
 * inheritance. hasAccess is true when that union is non-empty.
 */
export class UserPermissions {
    constructor(user = {}) {
        const roles = Array.isArray(user.authorizationRoles) ? [...user.authorizationRoles] : [];
        const permissions = Array.isArray(user.permissions) ? [...user.permissions] : [];
        this.email = typeof user.email === 'string' ? user.email : '';
        this.roles = roles.sort();
        this.permissions = permissions.sort();
        this.hasAccess = this.permissions.length > 0;
        this.evaluatedAt = user.evaluatedAt;
        this.expiresAt = user.expiresAt;
    }

    toJSON() {
        return {
            email: this.email,
            hasAccess: this.hasAccess,
            roles: this.roles,
            permissions: this.permissions,
            evaluatedAt: this.evaluatedAt,
            expiresAt: this.expiresAt
        };
    }
}
