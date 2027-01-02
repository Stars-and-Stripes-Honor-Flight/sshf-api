/**
 * Help docs loader contract (issue #250, plan items 1–5 and 32).
 *
 * models/help_docs.js exports:
 * - loadHelpDocs({ docsDir })
 * - DEFAULT_HELP_DOCS_DIR
 */
import { expect } from 'chai';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    HELP_FIXTURE_DIR,
    HELP_INVALID_FIXTURE_ROOT,
    REAL_HELP_DOCS_DIR,
    loadModule
} from './help_helpers.js';

async function loadHelpDocsModule() {
    const mod = await loadModule('../models/help_docs.js', 'models/help_docs.js');
    expect(mod.loadHelpDocs, 'loadHelpDocs').to.be.a('function');
    return mod;
}

function topicBySlug(docs, slug) {
    const topics = docs.topics ?? docs;
    expect(topics, 'topics').to.be.an('array');
    const topic = topics.find((item) => item.slug === slug);
    expect(topic, `topic ${slug}`).to.exist;
    return topic;
}

function corpusText(docs) {
    if (typeof docs.corpus === 'string') {
        return docs.corpus;
    }
    if (typeof docs.groundingCorpus === 'string') {
        return docs.groundingCorpus;
    }
    expect.fail('loadHelpDocs() must return a grounding corpus string');
}

describe('Help docs loader', () => {
    it('parses front matter and strips it from markdown', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();
        const docs = loadHelpDocs({ docsDir: HELP_FIXTURE_DIR });
        const topic = topicBySlug(docs, 'flights-and-roster');

        expect(topic.title).to.equal('Flights and the flight roster');
        expect(topic.slug).to.equal('flights-and-roster');
        expect(topic.order).to.equal(1);
        expect(topic.routes).to.deep.equal(['/flights', '/search-flights', '/flights/details']);
        expect(topic.requires).to.equal('records:read');
        expect(topic.markdown).to.be.a('string');
        expect(topic.markdown).to.not.match(/^---/);
        expect(topic.markdown).to.include('{#training-check-in}');
        expect(topic.markdown).to.include('Training check-in');
    });

    it('splits sections on headings and reads explicit {#anchor} ids', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();
        const docs = loadHelpDocs({ docsDir: HELP_FIXTURE_DIR });
        const topic = topicBySlug(docs, 'flights-and-roster');

        expect(topic.sections).to.be.an('array').that.is.not.empty;
        expect(topic.sections.map((section) => section.anchor)).to.include.members([
            'flights-and-roster',
            'training-check-in'
        ]);
        const training = topic.sections.find((section) => section.anchor === 'training-check-in');
        expect(training.title).to.equal('Training check-in');
        expect(training.title).to.not.include('{#');
    });

    it('rejects duplicate slugs, duplicate anchors within a topic, and malformed anchors', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();

        expect(() => loadHelpDocs({
            docsDir: path.join(HELP_INVALID_FIXTURE_ROOT, 'duplicate-slug')
        })).to.throw(/duplicate slug/i);

        expect(() => loadHelpDocs({
            docsDir: path.join(HELP_INVALID_FIXTURE_ROOT, 'duplicate-anchor')
        })).to.throw(/duplicate anchor/i);

        expect(() => loadHelpDocs({
            docsDir: path.join(HELP_INVALID_FIXTURE_ROOT, 'malformed-anchor')
        })).to.throw(/malformed anchor|invalid anchor/i);
    });

    it('replaces image syntax with caption text in the grounding corpus', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();
        const docs = loadHelpDocs({ docsDir: HELP_FIXTURE_DIR });
        const corpus = corpusText(docs);

        expect(corpus).to.include('Sample roster figure');
        expect(corpus).to.not.include('![Sample roster figure](img/sample-figure.png)');
        expect(corpus).to.include('[section flights-and-roster#training-check-in]');
    });

    it('resolves fixture paths with path.join and fileURLToPath so Windows can load them', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();
        const docsDir = path.join(
            path.dirname(fileURLToPath(import.meta.url)),
            'fixtures',
            'help-docs'
        );
        const docs = loadHelpDocs({ docsDir });
        expect(topicBySlug(docs, 'overview').title).to.equal('Overview');

        const sourcePath = path.join(
            path.dirname(fileURLToPath(import.meta.url)),
            '..',
            'models',
            'help_docs.js'
        );
        const source = fs.readFileSync(sourcePath, 'utf8');
        const code = source
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, '')
            .replace(/([^:])\/\/.*$/gm, '$1');
        expect(code).to.match(/path\.join|from 'node:path'|from \"node:path\"/);
        expect(code).to.include('fileURLToPath');
        expect(code).to.not.match(/['"`]docs\/help/);
        expect(code).to.not.match(/docs\\\\help/);
    });

    it('loads every real docs/help markdown file with unique slugs, anchors, images, and allowlisted routes', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();
        const { HELP_ROUTES } = await loadModule('../utils/help_routes.js', 'utils/help_routes.js');
        expect(fs.existsSync(REAL_HELP_DOCS_DIR), 'docs/help').to.equal(true);

        const docs = loadHelpDocs({ docsDir: REAL_HELP_DOCS_DIR });
        const topics = docs.topics ?? [];
        expect(topics.length).to.be.greaterThan(0);

        const slugs = topics.map((topic) => topic.slug);
        expect(new Set(slugs).size).to.equal(slugs.length);

        const allowlist = HELP_ROUTES ?? docs.allowlist;
        expect(allowlist, 'route allowlist').to.exist;

        for (const topic of topics) {
            const anchors = (topic.sections ?? []).map((section) => section.anchor);
            expect(new Set(anchors).size, topic.slug).to.equal(anchors.length);
            for (const route of topic.routes ?? []) {
                const allowed = Array.isArray(allowlist)
                    ? allowlist.some((entry) => (entry.route ?? entry) === route)
                    : Boolean(allowlist[route]);
                expect(allowed, `${topic.slug} route ${route}`).to.equal(true);
            }
        }

        const markdownFiles = fs.readdirSync(REAL_HELP_DOCS_DIR).filter((name) => name.endsWith('.md'));
        expect(markdownFiles.length).to.equal(topics.length);
    });

    it('keeps independently citable theme and phone sections in the shipped topics', async () => {
        const { loadHelpDocs } = await loadHelpDocsModule();
        const docs = loadHelpDocs({ docsDir: REAL_HELP_DOCS_DIR });
        const topic = topicBySlug(docs, 'themes-and-phone');
        expect(topic.sections.map((section) => section.anchor)).to.include.members([
            'themes-and-phone',
            'light-and-dark-themes',
            'it-works-great-on-a-phone'
        ]);
        expect(topic.markdown).to.include('## Light and dark themes {#light-and-dark-themes}');
        expect(topic.markdown).to.include('## It works great on a phone {#it-works-great-on-a-phone}');
    });

    it('does not ship the one-off v2.2.0 guide conversion script', () => {
        const scriptPath = path.join(
            path.dirname(fileURLToPath(import.meta.url)),
            '..',
            'scripts',
            'help',
            'convert_guide_v220.mjs'
        );
        expect(fs.existsSync(scriptPath), scriptPath).to.equal(false);
    });
});
