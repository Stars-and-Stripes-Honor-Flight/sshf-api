import { getHelpRoute, userMayOpenHelpRoute } from '../utils/help_routes.js';

const MARKDOWN_LINK_URL = /\[([^\]]*)\]\(\s*https?:\/\/[^)]+\)/gi;
const BARE_URL_PATTERN = /https?:\/\/\S+/gi;
const MAX_SOURCES = 3;
const MAX_LINKS = 3;

/**
 * Strip URLs the model may have written into the answer text.
 * @param {string} answer
 * @returns {string}
 */
export function stripUrlsFromAnswer(answer) {
    if (typeof answer !== 'string') {
        return '';
    }
    return answer
        .replace(MARKDOWN_LINK_URL, '$1')
        .replace(BARE_URL_PATTERN, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+$/gm, '')
        .trim();
}

/**
 * @param {object} parsed
 * @param {object} docs loaded help docs with index map
 * @param {string[]} permissions
 * @returns {{ answer: string, answered: boolean, sources: object[], links: object[] }}
 */
export function buildHelpAskResult(parsed, docs, permissions) {
    const answerRaw = typeof parsed?.answer === 'string' ? parsed.answer : '';
    const answer = stripUrlsFromAnswer(answerRaw);
    const answered = parsed?.answered === true;

    const sourceIds = Array.isArray(parsed?.sources) ? parsed.sources.map(String) : [];
    const uniqueSources = [];
    const sourceSeen = new Set();
    for (const id of sourceIds) {
        if (sourceSeen.has(id) || uniqueSources.length >= MAX_SOURCES) {
            continue;
        }
        const meta = docs?.index?.get(id);
        if (!meta) {
            continue;
        }
        sourceSeen.add(id);
        uniqueSources.push({
            slug: meta.slug,
            anchor: meta.anchor,
            title: meta.title,
            topicTitle: meta.topicTitle
        });
    }

    const linkRoutes = Array.isArray(parsed?.links) ? parsed.links.map(String) : [];
    const uniqueLinks = [];
    const linkSeen = new Set();
    for (const route of linkRoutes) {
        if (linkSeen.has(route) || uniqueLinks.length >= MAX_LINKS) {
            continue;
        }
        if (!userMayOpenHelpRoute(route, permissions)) {
            continue;
        }
        const entry = getHelpRoute(route);
        if (!entry) {
            continue;
        }
        linkSeen.add(route);
        uniqueLinks.push({ label: entry.label, route: entry.route });
    }

    return {
        answer,
        answered,
        sources: uniqueSources,
        links: uniqueLinks
    };
}

export const HELP_RESPONSE_SCHEMA = Object.freeze({
    type: 'OBJECT',
    required: ['answer', 'answered', 'sources', 'links'],
    properties: {
        answer: { type: 'STRING' },
        answered: { type: 'BOOLEAN' },
        sources: {
            type: 'ARRAY',
            items: { type: 'STRING' }
        },
        links: {
            type: 'ARRAY',
            items: { type: 'STRING' }
        }
    }
});