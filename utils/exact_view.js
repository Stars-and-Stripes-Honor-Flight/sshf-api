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
 * @param {{ includeDocs?: boolean, errorMessage?: string, exactFirstKey?: boolean }} [options]
 * @returns {Promise<object[]>}
 */
export async function readExactView(req, viewName, keyValue, options = {}) {
    return readViewRange(req, viewName, [keyValue], [keyValue, {}], options);
}

/**
 * Read every row of a _design/basic view between startkey and endkey
 * (inclusive), in pages of VIEW_PAGE_SIZE. startkey and endkey must share
 * the same first element.
 *
 * With exactFirstKey, only rows whose first key element is strictly equal to
 * startkey[0] are kept. CouchDB compares strings with ICU collation, which
 * treats some different strings as equal (for example "None" and
 * "None\u200b"), so the range alone can return rows for another first key
 * element. Those rows are paged past without being retained.
 *
 * @param {object} req Express request carrying the CouchDB session
 * @param {string} viewName View name in _design/basic
 * @param {Array} startkey Range start key
 * @param {Array} endkey Range end key
 * @param {{ includeDocs?: boolean, errorMessage?: string, exactFirstKey?: boolean }} [options]
 * @returns {Promise<object[]>}
 */
export async function readViewRange(req, viewName, startkey, endkey, options = {}) {
    const {
        includeDocs = true,
        errorMessage = 'Failed to read view',
        exactFirstKey = false
    } = options;
    const rows = [];
    const firstKey = startkey[0];
    let pageStartkey = startkey;
    let startkeyDocId = null;
    const encodedEndkey = JSON.stringify(endkey);

    for (;;) {
        const params = new URLSearchParams();
        params.set('startkey', JSON.stringify(pageStartkey));
        params.set('endkey', encodedEndkey);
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
        for (const row of page) {
            if (!exactFirstKey || (Array.isArray(row?.key) && row.key[0] === firstKey)) {
                rows.push(row);
            }
        }
        if (page.length < VIEW_PAGE_SIZE) {
            return rows;
        }
        const last = page[page.length - 1];
        pageStartkey = last.key;
        startkeyDocId = last.id;
    }
}
