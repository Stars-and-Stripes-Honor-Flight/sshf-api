/**
 * Guards the repo copy of _design/basic (issue #165).
 *
 * The discovery test reads production code. Issue #166 removes CouchDB lists
 * from _design/basic, so REQUIRED_LISTS is empty: production code must not
 * reference a basic list. The folder test allows lists/ only while production
 * still names a list, and otherwise rejects leftover list files. The built
 * document from couchdb/design/basic has no lists key. The old list functions
 * stay frozen in test/fixtures/couchdb-lists/. Do not copy unused hf-basic
 * views (for example admin_duplicates) or lists (for example
 * accommodations-csv). None of the referenced views have a reduce.js on
 * hf-basic master; reduce.js is allowed only as an optional sibling of map.js.
 *
 * This file checks the tree directly and builds the basic design document:
 *   couchdb/design/basic/views/<view>/map.js
 *   couchdb/design/basic/lists/   absent once production references no lists
 * and nothing else at the top of that folder.
 *
 * A second guard covers _design/hf-app-review (issue #168). new_apps is not a
 * basic view. It is referenced by REVIEW_VIEW_PATH in routes/review-applications.js
 * and must live only under couchdb/design/hf-app-review, trimmed like couchapp
 * from https://github.com/shmakes/hf-app-review master (views/new_apps/map.js).
 *
 * Possible-match views (issue #173) are additive. match_by_last_name and
 * match_by_phone live on both designs. all_by_name and all_by_phone_number2
 * stay as they are.
 */
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDesignDoc } from '../scripts/design/build.mjs';
import { RecentActivityRequest } from '../models/recent_activity_request.js';
import { SearchRequest } from '../models/search_request.js';
import { UnpairedVeteranRequest } from '../models/unpaired_veteran_request.js';
import { WaitlistRequest } from '../models/waitlist_request.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const designRoot = join(repoRoot, 'couchdb', 'design', 'basic');

const REQUIRED_VIEWS = [
    'active_by_flight',
    'admin_recent_additions',
    'admin_recent_call_changes',
    'admin_recent_changes',
    'admin_recent_flight_changes',
    'admin_recent_pairing_changes',
    'all_by_flight_and_name',
    'all_by_flight_type_and_name',
    'all_by_name',
    'all_by_phone_number2',
    'all_by_scope_and_phone',
    'all_by_status_and_name',
    'all_by_status_type_and_name',
    'all_by_type_and_name',
    'flight_assignment',
    'flight_pairings',
    'flights',
    'match_by_last_name',
    'match_by_phone',
    'unpaired_veterans_by_last_name',
    'waitlist_guardians',
    'waitlist_veteran_groups',
    'waitlist_veterans',
    'waitlist_veterans_active'
];

const REQUIRED_LISTS = [];

function sorted(values) {
    return [...values].sort();
}

function walkSource(dir, files) {
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            walkSource(full, files);
        } else if (/\.(js|mjs)$/.test(entry)) {
            files.push(full);
        }
    }
    return files;
}

function readViewMap(source) {
    const block = source.match(/const VIEW_MAP = \{([\s\S]*?)\n\};/);
    expect(block, 'RecentActivityRequest.VIEW_MAP').to.not.equal(null);
    return Object.fromEntries([...block[1].matchAll(/(\w+)\s*:\s*'([^']+)'/g)].map((match) => (
        [match[1], match[2]]
    )));
}

function discoverDesignReferences() {
    const views = new Set();
    const lists = new Set();

    const searchCases = [
        { phone_num: '5551234' },
        { status: 'Active', flight: 'All' },
        { status: 'All', flight: 'SSHF-Nov2024' },
        { status: 'All', flight: 'All' }
    ];
    for (const data of searchCases) {
        views.add(new SearchRequest(data).getViewName());
    }

    for (const type of ['veterans', 'guardians']) {
        views.add(new WaitlistRequest({ type }).getViewName());
    }

    const viewMap = readViewMap(readFileSync(join(repoRoot, 'models', 'recent_activity_request.js'), 'utf8'));
    for (const [type, name] of Object.entries(viewMap)) {
        expect(new RecentActivityRequest({ type }).getViewName()).to.equal(name);
        views.add(name);
    }

    expect(new UnpairedVeteranRequest({ paired: true }).getViewName()).to.equal(null);
    views.add(new UnpairedVeteranRequest({ paired: false }).getViewName());

    const files = [];
    for (const relative of ['routes', join('scripts', 'parity')]) {
        walkSource(join(repoRoot, relative), files);
    }
    for (const file of files) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/_design\/basic\/_view\/([A-Za-z0-9_]+)/g)) {
            views.add(match[1]);
        }
        for (const match of source.matchAll(/_design\/basic\/_list\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_]+)/g)) {
            lists.add(match[1]);
            views.add(match[2]);
        }
        for (const match of source.matchAll(/listName:\s*'([A-Za-z0-9_-]+)'/g)) {
            lists.add(match[1]);
        }
        for (const match of source.matchAll(/viewName:\s*'([A-Za-z0-9_]+)'/g)) {
            views.add(match[1]);
        }
        for (const match of source.matchAll(/readExactView\(\s*req\s*,\s*'([A-Za-z0-9_]+)'/g)) {
            views.add(match[1]);
        }
    }

    views.delete(null);
    views.delete(undefined);
    return { views: sorted(views), lists: sorted(lists) };
}

function nonEmpty(file) {
    return existsSync(file) && readFileSync(file, 'utf8').trim().length > 0;
}

describe('design doc reference guard', () => {
    it('derives the approved _design/basic names from production code', () => {
        const found = discoverDesignReferences();
        for (const view of found.views) {
            expect(REQUIRED_VIEWS, view).to.include(view);
        }
        expect(found.views).to.include.members([
            'all_by_type_and_name',
            'all_by_status_type_and_name',
            'all_by_flight_type_and_name',
            'all_by_scope_and_phone'
        ]);
        expect(found.lists).to.deep.equal(REQUIRED_LISTS);
        expect(found.views).to.not.include('new_apps');
        expect(found.views).to.not.include('admin_duplicates');
        expect(found.lists).to.not.include('accommodations-csv');
    });

    it('stores every referenced view and list, and nothing else, in couchdb/design/basic', () => {
        const found = discoverDesignReferences();
        const views = sorted(new Set([...REQUIRED_VIEWS, ...found.views]));
        const lists = sorted(new Set([...REQUIRED_LISTS, ...found.lists]));
        const problems = [];

        if (!existsSync(designRoot)) {
            problems.push(`missing directory ${designRoot}`);
        } else {
            const top = readdirSync(designRoot);
            for (const entry of top) {
                if (entry !== 'views' && entry !== 'lists') {
                    problems.push(`extra top-level entry ${join(designRoot, entry)}`);
                }
            }
            if (!top.includes('views')) {
                problems.push(`missing directory ${join(designRoot, 'views')}`);
            }
            if (lists.length > 0 && !top.includes('lists')) {
                problems.push(`missing directory ${join(designRoot, 'lists')}`);
            }
        }

        const viewsDir = join(designRoot, 'views');
        if (existsSync(viewsDir)) {
            for (const name of readdirSync(viewsDir)) {
                const viewDir = join(viewsDir, name);
                if (!views.includes(name) || !statSync(viewDir).isDirectory()) {
                    problems.push(`extra view ${viewDir}`);
                    continue;
                }
                for (const entry of readdirSync(viewDir)) {
                    if (entry !== 'map.js' && entry !== 'reduce.js') {
                        problems.push(`extra view file ${join(viewDir, entry)}`);
                    }
                }
            }
        }

        const listsDir = join(designRoot, 'lists');
        if (existsSync(listsDir)) {
            for (const entry of readdirSync(listsDir)) {
                const listName = entry.endsWith('.js') ? entry.slice(0, -3) : entry;
                if (!lists.includes(listName) || !entry.endsWith('.js') || !statSync(join(listsDir, entry)).isFile()) {
                    problems.push(`extra list ${join(listsDir, entry)}`);
                }
            }
        }

        for (const name of views) {
            const mapPath = join(viewsDir, name, 'map.js');
            if (!nonEmpty(mapPath)) {
                problems.push(`empty or missing ${mapPath}`);
            }
            const reducePath = join(viewsDir, name, 'reduce.js');
            if (existsSync(reducePath) && !nonEmpty(reducePath)) {
                problems.push(`empty ${reducePath}`);
            }
        }
        for (const name of lists) {
            const listPath = join(listsDir, `${name}.js`);
            if (!nonEmpty(listPath)) {
                problems.push(`empty or missing ${listPath}`);
            }
        }

        expect(problems, problems.join('\n')).to.deep.equal([]);
    });

    it('builds _design/basic with views and no lists key', () => {
        const doc = buildDesignDoc(designRoot);
        expect(doc._id).to.equal('_design/basic');
        expect(doc.language).to.equal('javascript');
        expect(doc.views).to.have.property('active_by_flight');
        expect(doc.views).to.have.property('flight_pairings');
        expect(Object.keys(doc).sort()).to.deep.equal(['_id', 'language', 'views']);
    });

    it('keeps all_by_name and all_by_phone_number2 unchanged', () => {
        const hashes = {
            'couchdb/design/basic/views/all_by_name/map.js':
                '5a528d0cfc822c28cef6749a704b7aad564ad4dfe357ba7ecc07966da0374551',
            'couchdb/design/basic/views/all_by_phone_number2/map.js':
                'a5136572236a142ca3fac29746ee5d3e04eecdf9ddcb7853c0fe085ef4fec6dd'
        };
        for (const [relative, expected] of Object.entries(hashes)) {
            const text = readFileSync(join(repoRoot, relative), 'utf8').replace(/\r\n/g, '\n');
            const actual = createHash('sha256').update(text).digest('hex');
            expect(actual, relative).to.equal(expected);
        }
    });
});

const reviewDesignRoot = join(repoRoot, 'couchdb', 'design', 'hf-app-review');
const newAppsFixture = join(repoRoot, 'test', 'fixtures', 'hf-app-review-new_apps.map.js');
const REQUIRED_REVIEW_VIEWS = [
    'apps_by_status_last_name',
    'apps_by_status_type',
    'match_by_last_name',
    'match_by_phone',
    'new_apps'
];

function couchappTrim(text) {
    return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function designViewReferences() {
    const byDesign = new Map();
    const files = [];
    for (const relative of ['routes', join('scripts', 'parity')]) {
        walkSource(join(repoRoot, relative), files);
    }
    for (const file of files) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/_design\/([A-Za-z0-9_-]+)\/_view\/([A-Za-z0-9_]+)/g)) {
            const design = match[1];
            const view = match[2];
            if (!byDesign.has(design)) {
                byDesign.set(design, new Set());
            }
            byDesign.get(design).add(view);
        }
    }
    return byDesign;
}

describe('hf-app-review design doc reference guard', () => {
    it('finds hf-app-review list and match views on _design/hf-app-review', () => {
        const source = readFileSync(join(repoRoot, 'routes', 'review-applications.js'), 'utf8');
        expect(source).to.match(/const REVIEW_VIEW_PATH = '_design\/hf-app-review\/_view\/new_apps'/);

        const byDesign = designViewReferences();
        expect(sorted(byDesign.keys())).to.deep.equal(['basic', 'hf-app-review']);
        expect(sorted(byDesign.get('hf-app-review'))).to.deep.equal(REQUIRED_REVIEW_VIEWS);
        expect(sorted(byDesign.get('basic'))).to.not.include('new_apps');
        for (const name of byDesign.get('basic')) {
            expect(REQUIRED_VIEWS, name).to.include(name);
        }
        expect(existsSync(join(designRoot, 'views', 'new_apps'))).to.equal(false);
    });

    it('stores new_apps, and nothing else, in couchdb/design/hf-app-review', () => {
        const expectedMap = couchappTrim(readFileSync(newAppsFixture, 'utf8'));
        const byDesign = designViewReferences();
        const problems = [];
        const views = sorted(new Set([
            ...(byDesign.get('hf-app-review') || []),
            ...REQUIRED_REVIEW_VIEWS
        ]));
        if (!views.includes('new_apps')) {
            problems.push('production code does not reference _design/hf-app-review/_view/new_apps');
        }

        if (!existsSync(reviewDesignRoot)) {
            problems.push(`missing directory ${reviewDesignRoot}`);
        } else {
            for (const entry of readdirSync(reviewDesignRoot)) {
                if (entry !== 'views') {
                    problems.push(`extra top-level entry ${join(reviewDesignRoot, entry)}`);
                }
            }
        }

        const viewsDir = join(reviewDesignRoot, 'views');
        if (existsSync(viewsDir)) {
            for (const name of readdirSync(viewsDir)) {
                const viewDir = join(viewsDir, name);
                if (!views.includes(name) || !statSync(viewDir).isDirectory()) {
                    problems.push(`extra view ${viewDir}`);
                    continue;
                }
                for (const entry of readdirSync(viewDir)) {
                    if (entry === 'map.js') {
                        continue;
                    }
                    if (name === 'apps_by_status_type' && entry === 'reduce.js') {
                        continue;
                    }
                    problems.push(`extra view file ${join(viewDir, entry)}`);
                }
            }
        }

        for (const name of views) {
            const mapPath = join(viewsDir, name, 'map.js');
            if (!nonEmpty(mapPath)) {
                problems.push(`empty or missing ${mapPath}`);
                continue;
            }
            const actual = couchappTrim(readFileSync(mapPath, 'utf8'));
            if (name === 'new_apps' && actual !== expectedMap) {
                problems.push(
                    `${mapPath} is not views/new_apps/map.js from hf-app-review master `
                    + 'after couchapp trim (normalize CR LF to LF, then strip)'
                );
            }
        }

        const basicNewApps = join(designRoot, 'views', 'new_apps');
        if (existsSync(basicNewApps)) {
            problems.push(`new_apps must not be stored in ${basicNewApps}`);
        }

        expect(problems, problems.join('\n')).to.deep.equal([]);
    });

    it('builds match_by_last_name and match_by_phone on basic and hf-app-review', () => {
        const basic = buildDesignDoc(designRoot);
        const review = buildDesignDoc(reviewDesignRoot, { design: 'hf-app-review' });
        expect(basic.views).to.have.property('all_by_name');
        expect(basic.views).to.have.property('all_by_phone_number2');
        for (const name of ['match_by_last_name', 'match_by_phone']) {
            expect(basic.views, `basic ${name}`).to.have.property(name);
            expect(basic.views[name].map.trim().length, `basic ${name}`).to.be.greaterThan(0);
            expect(review.views, `hf-app-review ${name}`).to.have.property(name);
            expect(review.views[name].map.trim().length, `hf-app-review ${name}`).to.be.greaterThan(0);
            expect(Object.keys(basic.views[name]), `basic ${name}`).to.deep.equal(['map']);
            expect(Object.keys(review.views[name]), `hf-app-review ${name}`).to.deep.equal(['map']);
        }
    });

    it('documents applying match views and building indexes before the API', () => {
        const readme = readFileSync(join(repoRoot, 'scripts/design/README.md'), 'utf8');
        expect(readme).to.include('match_by_last_name');
        expect(readme).to.include('match_by_phone');
        const designFirst = readme.search(/Apply the design documents first/);
        const thenApi = readme.search(/then deploy the API/);
        expect(designFirst, 'Apply the design documents first').to.be.at.least(0);
        expect(thenApi, 'then deploy the API').to.be.greaterThan(designFirst);
        expect(readme.slice(designFirst, thenApi)).to.match(/indexes build/);
    });
});
