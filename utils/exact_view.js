import { dbFetch, stableDatabaseError } from './db.js';

export const VIEW_PAGE_SIZE = 500;

function databaseBase() {
    return `${process.env.DB_URL}/${process.env.DB_NAME}`;
}

/**
 * Read every row of a _design/basic view whose first key element equals
 * keyValue exactly, in pages of VIEW_PAGE_SIZE.
 *
 * The range is [keyValue] .. [keyValue, {}]. A string suffix end key such as
 * keyValue + '\ufff0' or keyValue + 'Z' must not be used here: it also selects
 * every other key that starts with keyValue (for example "SSHF-Apr2026-B").
 *
 * @param {object} req Express request carrying the CouchDB session
 * @param {string} viewName View name in _design/basic
 * @param {string} keyValue Exact first key element
 * @param {{ includeDocs?: boolean, errorMessage?: string }} [options]
 * @returns {Promise<object[]>}
 */
export async function readExactView(req, viewName, keyValue, options = {}) {
    const { includeDocs = true, errorMessage = 'Failed to read view' } = options;
    const rows = [];
    let startkey = [keyValue];
    let startkeyDocId = null;
    const endkey = JSON.stringify([keyValue, {}]);

    for (;;) {
        const params = new URLSearchParams();
        params.set('startkey', JSON.stringify(startkey));
        params.set('endkey', endkey);
        if (includeDocs) {
            params.set('include_docs', 'true');
        }
        params.set('limit', String(VIEW_PAGE_SIZE));
        if (startkeyDocId !== null) {
            params.set('startkey_docid', startkeyDocId);
            params.set('skip', '1');
        }

        const response = await dbFetch(
            req,
            `${databaseBase()}/_design/basic/_view/${viewName}?${params.toString()}`
        );
        if (!response.ok) {
            let data = {};
            try {
                data = await response.json();
            } catch {
                data = {};
            }
            throw new Error(stableDatabaseError(errorMessage, data, response.status));
        }

        const data = await response.json();
        const page = Array.isArray(data?.rows) ? data.rows : [];
        rows.push(...page);
        if (page.length < VIEW_PAGE_SIZE) {
            return rows;
        }
        const last = page[page.length - 1];
        startkey = last.key;
        startkeyDocId = last.id;
    }
}
