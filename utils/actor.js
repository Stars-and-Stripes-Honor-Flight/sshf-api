/**
 * Actor label written to record history lines and metadata created_by /
 * updated_by: `Display Name <verified@email> (account-id)`.
 *
 * The email and stable Google account id are bound by utils/authenticate.js
 * from the introspected token. Google profile names (firstName/lastName) are
 * chosen by the account holder, so they are only a display label. The label
 * strips characters a name could use to impersonate the identity part
 * (`<`, `>`, `(`, `)`, `@`) or to inject a second `by:` that the
 * recent-activity views would parse as the actor.
 *
 * A user with neither an email nor an id gets the name alone. Only callers
 * that build a user by hand (maintenance scripts, unit tests) reach that
 * case: the authenticator refuses sign-ins without an email or id.
 *
 * @param {string|{email?: string, id?: string, firstName?: string, lastName?: string}} user
 * @returns {string}
 */
export function getActorLabel(user) {
    if (!user) {
        return '';
    }
    if (typeof user === 'string') {
        return user;
    }
    const email = typeof user.email === 'string' ? user.email.trim() : '';
    const id = user.id === undefined || user.id === null ? '' : String(user.id).trim();
    const name = displayName(user);
    if (!email && !id) {
        return name;
    }
    return [
        name,
        email ? `<${email}>` : '',
        id ? `(${id})` : ''
    ].filter(Boolean).join(' ');
}

const MAX_DISPLAY_NAME_LENGTH = 100;

function displayName(user) {
    return [user.firstName, user.lastName]
        .filter((part) => typeof part === 'string')
        .join(' ')
        .replace(/[^\p{L}\p{M}\p{N}' .-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_DISPLAY_NAME_LENGTH)
        .trim();
}
