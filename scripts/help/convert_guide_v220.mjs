#!/usr/bin/env node
/**
 * Convert user guide v2.2.0 sources into docs/help/ (idempotent).
 * Source: /tmp/guide-v220/guide-body.md, figure map from build_pdf.py
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const SOURCE_DIR = process.env.GUIDE_V220_DIR ?? '/tmp/guide-v220';
const OUT_DIR = path.join(REPO_ROOT, 'docs', 'help');
const IMG_OUT = path.join(OUT_DIR, 'img');
const GUIDE_VERSION = '2.2.0';

/** @type {{ needle: string, images: { file: string, caption: string }[] }[]} */
const FIGURE_INSERTIONS = [
    ['**Your profile menu is always there.**', [['57-profile-menu', 'The profile menu: Account, Dark Mode (or Light Mode), and Sign out.']]],
    ['The numbers are kept for up to a minute', [['32-home-dashboard', 'The Dashboard: the Search card on top (with the Filter / Ask AI toggle), the Waitlist card by war era, and a progress card for each upcoming flight, now with a Medical forms bar.']]],
    ['Click the **x** on any chip to remove it, or **Clear search** to start over.', [
        ['33-home-search-results', 'A Dashboard search with its filter chips and results, and the Search, Clear search, Add filter, Load Search, and Save Search buttons.'],
        ['34-home-add-filter', 'Add filter: pick a Field, then its Operator and value.']
    ]],
    ["please don't type Social Security numbers or other sensitive information into it.", [
        ['58-ask-ai-empty', 'Ask AI selected: the box suggests an example, and Try: offers two ready-made questions.'],
        ['59-ask-ai-result', 'An Ask AI result: the blue note explains the search, shows Asked: and Edit question, and the chosen filters appear as chips above the results.'],
        ['60-ask-ai-partial', 'When part of a question could not be turned into filters, a yellow note lists what was left out and offers Run with these filters.']
    ]],
    ['**Save the searches you use a lot.**', [['35-home-load-search', 'Load Search lists your saved searches; four examples come ready-made.']]],
    ['Team members with the Write role also see **+ New Veteran**', [
        ['36-search-toolbar', 'Veterans & Guardians: one search box, the Status and Flight dropdowns, the results count, and the + New Veteran / + New Guardian buttons.'],
        ['37-phone-search', 'A last-name search: the letters that matched are in bold, with the results count and Clear all under the box. Type the digits of a phone number into the same box to search by phone instead.']
    ]],
    ['**The Flights list**', [['62-flights-list', 'The Flights list: Active, Past, and All tabs, Search flights…, Year and Status, Refresh, a seat bar on each card, and New Flight.']]],
    ['Three tabs: **Roster**, **Assignments & Bus Check**, and **Stops & Stats**', [['05-flight-details-top', 'The top of a flight: the header buttons, the summary tiles, the Seats bar, the three tabs, and the Roster in Ops view.']]],
    ['A line such as **Showing all 140 pairs**', [['63-roster-ops-view', 'The roster toolbar: View buttons, Issues / All, Sort by, search, All Buses, No guardian, and Filters, with the Issue type bar and the Ops columns (Group, Readiness).']]],
    ['keeps your **View** and **Sort by** choices |', [['64-filters-popover', 'The Filters panel: Status, Passengers, Crew, and Caller, with Reset and Done.']]],
    ['pick one position under **Crew** to line up', [['29-roster-crew-filter', 'A headset next to the name marks a crew guardian.']]],
    ['On a completed flight, the queue is look-only.', [
        ['66-training-checkin', 'View → Training: the guardian check-in queue in last-name order, with the progress strip, search, From A / To Z, Session, and the quick filters.'],
        ['67-training-checkin-drawer', 'Click a guardian to open their details in the panel beside the queue, then click Check in & Next.']
    ]],
    ['Tap again to see everyone. The app remembers your choice for that flight.', [['71-mail-call-veterans-focus', 'Mail Call view, with the Mail Call filters bar: Veterans focus and Missing mail only.']]],
    ['Click **Save stops**.', [['68-stops-and-stats', 'The Stops & Stats tab: the Stops section (Alpha and Bravo lists, Add Alpha stop / Add Bravo stop, Save stops) above Flight Statistics.']]],
    ['click **Complete Flight** again to finish the rest.', [['26-complete-flight-dialog', 'Complete Flight asks before it changes anything.']]],
    ["onto last spring's flight.", [['22-completed-flight', 'A completed flight: the Completed chip, no Complete Flight button, and a look-only roster, while Print guardian list, Flight packet, and Export still work.']]],
    ['Click **Cancel** to stop, or **Continue anyway** if you mean to.', [['65-assignments-bus-check', 'The Assignments & Bus Check tab: Assignments counts, Add Veterans from Waitlist, and Bus Check.']]],
    ['Page controls sit at the **top and the bottom** of the list', [['70-activity-log', 'Recent Activity: the Change column with readable change pills, Changed By, and page controls at the top right.']]],
    ['make sure **War Era** is filled in.', [
        ['08-waitlist-toolbar', 'The veteran waitlist: Last name starts with, the Veterans / Guardians toggle, the Conflict, Group, and Status dropdowns, page controls at the top right, and Activate Future Status.'],
        ['40-waitlist-bottom-pager', 'At the bottom of the list: the 1–100 range and the next-page arrow.']
    ]],
    ['click **Activate** again to finish.', [['27-waitlist-activate-dialog', 'The Activate Future Status dialog: pick the Future status, then click Activate.']]],
    ['| **Status note** |', [['02-review-form-veteran-top', 'The top of a veteran application: the Possible duplicates found box and the Applicant fields.']]],
    ['Before you accept anyone, the app quietly checks', [['41-review-possible-duplicates', 'Possible duplicates found: each line shows the match, its type, where it was found, its Score, and the reasons.']]],
    ['The Status note goes along with the change.', [
        ['03-review-form-buttons', 'The Status note and the buttons at the bottom: Save corrections, Accept into logistics, and Hold / Reject / Trash.'],
        ['42-review-accept-dialog', 'The Accept into logistics confirmation mentions any possible duplicate.'],
        ['43-review-reject-dialog', 'Reject needs a Status note first.'],
        ['44-review-unsaved-corrections', 'Unsaved corrections: Cancel, Discard corrections, or Save corrections & set status.']
    ]],
    ['jumps straight to the new record.', [['04-review-accepted', 'An accepted application: the Accepted chip and the Open logistics record link.']]],
    ['Click **Export PDF** or **Export CSV**.', [
        ['45-reports-picker', 'The Report list is grouped into Flight Day, Rosters, and Call Center, with a PDF or CSV badge on each.'],
        ['46-reports-flight-packet', 'Flight Packet selected: pick the Flight, then click Export PDF.'],
        ['49-reports-roster-include', 'Flight Roster adds the Include choice (All / Veterans / Guardians) and Export CSV.']
    ]],
    ['Get it from **Reports → Flight Packet → Export PDF**', [
        ['47-flight-packet-roster', 'A bus roster page: date, bus color and captain, roll-call columns for each stop, and the crew list at the bottom.'],
        ['48-flight-packet-cells', 'The cell-phone page for the same bus: Seat, Guardian Last, Guardian First, Cell number, and Notes.']
    ]],
    ['A landscape PDF opens, ready for your printer.', [['20-print-guardian-list-dialog', 'Pick your letters; the dialog counts the guardians for you.']]],
    ['the box is checked only when all of them have it).', [['21-guardian-list-pdf', 'A printed guardian list, ready for the check-in table.']]],
    ['Repeat until you have it all.', [['31-adhoc-query-csv', 'The Tabular Text tab, ready to copy into a spreadsheet.']]],
    ['**War era** includes **Cold War** and **Gulf War**.', [
        ['28-guardian-crew-fields', "Crew Position and Comms Username in a guardian's Call Center card."],
        ['30-phone-mask', 'Type the digits; the dashes appear on their own.'],
        ['51-copy-veteran-address', 'The Emergency Contact card, with Copy Veteran Address at the top right.'],
        ['52-copy-address-alternate', 'On the Alternate Contact card, Copy Veteran Address and Copy Emergency Contact Address sit side by side (the second is grayed out here because there is no emergency address to copy).'],
        ['53-copy-address-replace-dialog', 'Replace existing contact address? lists what will be replaced; Cancel leaves it alone.'],
        ['54-mobility-level', 'Mobility Level: hover over a button to see what the level means.'],
        ['55-form-sections-bar', 'The Form sections bar and the Veterans & Guardians / name trail at the top of a record.'],
        ['24-birth-date-age', 'Create Veteran: Birth Date (with the age) and Gender are required.'],
        ['23-copy-to-new-guardian', 'The bottom bar of a guardian record, with Copy to New Guardian on the left.']
    ]],
    ['the data stays the same either way.', [['11-dark-mode-roster', 'A flight page in dark mode.']]],
    ['Flight roster controls stack vertically so filters stay usable with a thumb', [['01-phone-menu', 'On a narrow screen the menu slides in from the left when you tap the menu icon, starting with Dashboard.']]],
    ['**Which version am I on?**', [['56-left-menu', 'The left menu, starting with Dashboard, with the version line at the very bottom: UI 2.2.0 · API 2.2.0.']]]
].map(([needle, images]) => ({ needle, images: images.map(([file, caption]) => ({ file, caption })) }));

const TOPICS = [
    {
        outfile: '00-overview.md',
        order: 0,
        slug: 'overview',
        title: 'Overview',
        routes: [],
        chapter: null,
        pick: (src) => {
            const why = extractBetween(src, '## Why we\'re here (one breath)', '## What\'s new in Version 2.2.0');
            const whatsNew = extractBetween(src, '## What\'s new in Version 2.2.0', '## 1. Getting in');
            const trimmedNew = whatsNew.replace(/^## What\'s new in Version 2\.2\.0\s*\n/, '').trim();
            const whyBlock = why
                .replace(/^## Why we're here \(one breath\)\s*\n/, '## Why we\'re here {#why-were-here}\n\n')
                .trim();
            const newBlock = trimmedNew
                ? `## What's new in Version 2.2.0 {#whats-new-in-version-220}\n\n${trimmedNew.trim()}`
                : '';
            return [whyBlock, newBlock].filter(Boolean).join('\n\n');
        },
        h1: 'Overview {#overview}'
    },
    {
        outfile: '01-sign-in.md',
        order: 1,
        slug: 'sign-in',
        title: 'Getting in (sign-in)',
        routes: [],
        chapter: /^## 1\. Getting in \(sign-in\)\s*\n/,
        h1: 'Getting in (sign-in) {#sign-in}',
        nextSectionLink: '/help/access-levels#access-levels'
    },
    {
        outfile: '02-access-levels.md',
        order: 2,
        slug: 'access-levels',
        title: 'What you can see and do (access levels)',
        routes: [],
        chapter: /^## 2\. What you can see and do \(access levels\)\s*\n/,
        h1: 'What you can see and do (access levels) {#access-levels}'
    },
    {
        outfile: '03-dashboard-and-search.md',
        order: 3,
        slug: 'dashboard-and-search',
        title: 'Dashboard and search',
        routes: ['/dashboard', '/search', '/search-flights'],
        requires: 'records:read',
        chapter: /^## 3\. Dashboard & finding people\s*\n/,
        h1: 'Dashboard and search {#dashboard-and-search}'
    },
    {
        outfile: '04-flights-and-roster.md',
        order: 4,
        slug: 'flights-and-roster',
        title: 'Flights and the flight roster',
        routes: ['/flights', '/search-flights', '/flights/details'],
        requires: 'records:read',
        chapter: /^## 4\. Flights & the flight roster \(the busy screen\)\s*\n/,
        h1: 'Flights and the flight roster {#flights-and-roster}'
    },
    {
        outfile: '05-recent-activity.md',
        order: 5,
        slug: 'recent-activity',
        title: 'Recent activity',
        routes: ['/recent-activity'],
        requires: 'records:read',
        chapter: /^## 5\. Recent activity\s*\n/,
        h1: 'Recent activity {#recent-activity}'
    },
    {
        outfile: '06-waitlist.md',
        order: 6,
        slug: 'waitlist',
        title: 'Wait lists',
        routes: ['/waitlist'],
        requires: 'records:read',
        chapter: /^## 6\. Wait lists\s*\n/,
        h1: 'Wait lists {#waitlist}',
        nextSectionLink: '/help/application-review#application-review'
    },
    {
        outfile: '07-application-review.md',
        order: 7,
        slug: 'application-review',
        title: 'Application review',
        routes: ['/review/applications'],
        requires: 'applications:review',
        chapter: /^## 7\. Application review\s*\n/,
        h1: 'Application review {#application-review}'
    },
    {
        outfile: '08-reports-printing-queries.md',
        order: 8,
        slug: 'reports-printing-queries',
        title: 'Reports, printing and queries',
        routes: ['/reports', '/query'],
        requires: 'exports:read',
        chapter: /^## 8\. Reports, printing & queries\s*\n/,
        h1: 'Reports, printing and queries {#reports-printing-queries}'
    },
    {
        outfile: '09-readiness-and-statistics.md',
        order: 9,
        slug: 'readiness-and-statistics',
        title: 'Readiness status and flight statistics',
        routes: ['/flights/details'],
        requires: 'records:read',
        chapter: /^## 9\. Readiness status & flight statistics\s*\n/,
        h1: 'Readiness status and flight statistics {#readiness-and-statistics}'
    },
    {
        outfile: '10-records-small-things.md',
        order: 10,
        slug: 'records-small-things',
        title: 'Veteran and guardian records: small things',
        routes: ['/search'],
        requires: 'records:read',
        chapter: /^## 10\. Veteran & guardian records: small things\s*\n/,
        h1: 'Veteran and guardian records: small things {#records-small-things}'
    },
    {
        outfile: '11-themes-and-phone.md',
        order: 11,
        slug: 'themes-and-phone',
        title: 'Themes and phone',
        routes: ['/dashboard'],
        requires: 'records:read',
        chapter: null,
        mergeChapters: [/^## 11\. Light & dark themes\s*\n/, /^## 12\. It works great on a phone\s*\n/],
        h1: 'Themes and phone {#themes-and-phone}'
    },
    {
        outfile: '12-getting-help.md',
        order: 12,
        slug: 'getting-help',
        title: 'If you need a hand',
        routes: [],
        chapter: /^## 13\. If you need a hand\s*\n/,
        h1: 'If you need a hand {#getting-help}'
    }
];

const SECTION_TOPIC = {
    1: ['sign-in', 'sign-in'],
    2: ['access-levels', 'access-levels'],
    3: ['dashboard-and-search', 'dashboard-and-search'],
    4: ['flights-and-roster', 'flights-and-roster'],
    5: ['recent-activity', 'recent-activity'],
    6: ['waitlist', 'waitlist'],
    7: ['application-review', 'application-review'],
    8: ['reports-printing-queries', 'reports-printing-queries'],
    9: ['readiness-and-statistics', 'readiness-and-statistics'],
    10: ['records-small-things', 'records-small-things'],
    11: ['themes-and-phone', 'themes-and-phone'],
    12: ['themes-and-phone', 'it-works-great-on-a-phone'],
    13: ['getting-help', 'getting-help']
};

function extractBetween(src, startMarker, endMarker) {
    const start = src.indexOf(startMarker);
    if (start < 0) return '';
    const from = start;
    const end = src.indexOf(endMarker, start + startMarker.length);
    return end < 0 ? src.slice(from) : src.slice(from, end);
}

function matchMultiline(src, re) {
    return src.match(re instanceof RegExp ? new RegExp(re.source, re.flags.includes('m') ? re.flags : `${re.flags}m`) : re);
}

function extractChapter(src, startRe, endRe) {
    const m = matchMultiline(src, startRe);
    if (!m) throw new Error(`Chapter not found: ${startRe}`);
    const start = m.index + m[0].length;
    const rest = src.slice(start);
    const endMatch = matchMultiline(rest, endRe);
    const body = endMatch ? rest.slice(0, endMatch.index) : rest;
    return body.trim();
}

function slugifyAnchor(text) {
    return text
        .toLowerCase()
        .replace(/[''']/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .replace(/-+/g, '-');
}

function preprocessGuide(raw) {
    let src = raw;
    src = src.replace(/^\*\*Reviewer key.*\n/m, '');
    src = src.replace('*Draft — Version 2.2.0 (for review)*  \n', '');
    src = src.replace('Screenshots come from our test site. Names and personal details are blurred.\n', '');
    src = src.replace(
        '*Stars and Stripes Honor Flight · Logistics App user guide · for Board & super volunteers · Version 2.2.0 · Draft*',
        ''
    );
    src = src.replace(/\s*\{(NEW|UPD)\}/g, '');
    if (src.includes('\n**Activate a Future status**')) {
        src = src.replace('\n**Activate a Future status**', '\n\n**Activate a Future status**', 1);
    }

    const lines = [];
    for (let ln of src.split('\n')) {
        if (ln.startsWith('> ')) ln = ln.slice(2);
        else if (ln === '>') ln = '';
        const isList = /^\s*(\* |\d+\. )/.test(ln);
        if (ln.endsWith('  ')) {
            ln = ln.trimEnd();
            if (!isList && !ln.startsWith('|')) ln += '\n';
        }
        lines.push(ln);
    }
    src = lines.join('\n');
    src = src.replace(/^---\s*$/gm, '');

    // Drop cover / TOC blocks
    src = src.replace(/^# Logistics App User Guide\s*\n[\s\S]*?(?=## Why we're here)/m, '');
    const tocStart = src.indexOf("## What's in this guide");
    if (tocStart >= 0) {
        const tocEnd = src.indexOf('## 1. Getting in', tocStart);
        if (tocEnd >= 0) src = src.slice(0, tocStart) + src.slice(tocEnd);
    }

    // Drop closing footer block
    src = src.replace(
        /\n\*Stars and Stripes Honor Flight · Logistics App user guide[\s\S]*$/m,
        ''
    );
    src = src.replace(/\n\*\*A tiny closing note\*\*[\s\S]*$/m, (block) => {
        // keep in getting-help only — strip here globally; chapter 13 will retain from split
        return '\n__CLOSING_NOTE_PLACEHOLDER__';
    });

    return src.trim() + '\n';
}

function afterBlock(s, needle, markdown) {
    const i = s.indexOf(needle);
    if (i < 0) throw new Error(`Figure needle not found: ${needle}`);
    let j = s.indexOf('\n\n', i);
    if (j < 0) j = s.length;
    return s.slice(0, j) + markdown + s.slice(j);
}

function insertFigures(src) {
    let out = src;
    for (const { needle, images } of FIGURE_INSERTIONS) {
        const md = images.map(({ file, caption }) => `\n\n![${caption}](img/${file}.png)\n`).join('');
        out = afterBlock(out, needle, md);
    }
    return out;
}

function applyPiiReplacements(text) {
    let t = text;
    t = t.replace(
        /Pick your @starsandstripeshonorflight\.org account/gi,
        'Pick your Workspace account'
    );
    t = t.replace(/@starsandstripeshonorflight\.org/gi, 'your Workspace account');
    t = t.replace(
        /your Stars and Stripes Honor Flight Google Workspace account/gi,
        'your Google Workspace account'
    );
    t = t.replace(/Pick your your Workspace account account/gi, 'Pick your Workspace account');
    t = t.replace(/Steve Schmechel \(IT Lead\)/g, 'IT Lead');
    t = t.replace(/Steve \(IT Lead\)/g, 'the IT Lead');
    t = t.replace(/Mark Stolaski/g, 'Google Workspace admin');
    t = t.replace(/Mark Medinger \(super volunteer\)/g, 'UX lead');
    t = t.replace(/Mark Medinger/g, 'UX lead');
    t = t.replace(
        /Ask (?:the IT Lead|Steve \(IT Lead\)) or (?:Mark Stolaski|Google Workspace admin)(?: \(Google Workspace questions\))?/g,
        'Ask the IT Lead or Google Workspace admin'
    );
    t = t.replace(/that Steve and Mark manage/g, 'that the IT Lead and Google Workspace admin manage');
    t = t.replace(/ask Steve—it/g, 'ask the IT Lead—it');
    t = t.replace(/\bask Steve\b/g, 'ask the IT Lead');
    t = t.replace(/Steve leads the backend side; UX lead leads the UX \/ screens/g, 'The IT Lead handles backend access; the UX lead handles screens and workflow feedback');

    // Section 13 contacts table
    t = t.replace(
        /\| Can't get into the app \/ missing a menu or button \| Steve Schmechel \(IT Lead\) — database & app access, roles \|[\s\S]*?\| Operational "who owns this on flight day\?" \| See the board contact directory \(Who Do I Contact\) — airport ops, mail call, apparel, medical, and more each have a named lead\. \|/m,
        `| Can't get into the app / missing a menu or button | IT Lead — database and app access, roles |
| :---- | :---- |
| Google Workspace / Drive login quirks | Google Workspace admin |
| "The screen should work like this…" feedback | Prefer the App Dev Feedback chat (and tracked issues) over long email chains. The IT Lead handles backend access; the UX lead handles screens and workflow feedback. |
| Operational "who owns this on flight day?" | See the board contact directory (Who Do I Contact) — airport ops, mail call, apparel, medical, and more each have a named lead. |`
    );

    return t;
}

function sectionHref(n) {
    const [slug, anchor] = SECTION_TOPIC[n];
    return `/help/${slug}#${anchor}`;
}

function linkSectionRefs(text) {
    let t = text;
    t = t.replace(
        /\(Sections 1–3\)/g,
        '([sign-in](/help/sign-in#sign-in), [access levels](/help/access-levels#access-levels), and [dashboard and search](/help/dashboard-and-search#dashboard-and-search))'
    );
    t = t.replace(/\(Section (\d+)\)/g, (_, n) => `[Section ${n}](${sectionHref(Number(n))})`);
    t = t.replace(/see Section (\d+)/gi, (_, n) => `see [Section ${n}](${sectionHref(Number(n))})`);
    return t;
}

function promoteStandaloneBoldHeadings(body) {
    const lines = body.split('\n');
    const out = [];
    for (const line of lines) {
        const m = line.match(/^\*\*([^*]+)\*\*\s*$/);
        if (m) {
            const title = m[1].trim();
            if (/^Tip:$|^Good to know:$/.test(title)) {
                out.push(line);
                continue;
            }
            const anchor = slugifyAnchor(title);
            out.push(`## ${title} {#${anchor}}`);
            continue;
        }
        out.push(line);
    }
    return out.join('\n');
}

function demoteInlineBoldHeadings(body) {
    // Lines like **Title** — rest become ## if they're major subsections (PDF h4 style with em dash)
    let t = body.replace(/^\*\*([^*]+)\*\* — /gm, (_, title) => `## ${title} {#${slugifyAnchor(title)}}\n\n`);
    t = t.replace(
        /^\*\*Which version am I on\?\*\* /gm,
        '## Which version am I on? {#which-version-am-i-on}\n\n'
    );
    // Trailing-double-space bold lines (e.g. **Access is intentional**)
    t = t.replace(/^\*\*([^*]+)\*\*  $/gm, (_, title) => {
        if (/^Tip:$|^Good to know:$/.test(title.trim())) return `**${title}**  `;
        return `## ${title} {#${slugifyAnchor(title)}}`;
    });
    return t;
}

function fixMergedThemes(body) {
    return body
        .replace(/^## 11\. Light & dark themes\s*\n/, '## Light and dark themes {#light-and-dark-themes}\n\n')
        .replace(/^## 12\. It works great on a phone\s*\n/, '\n## It works great on a phone {#it-works-great-on-a-phone}\n\n');
}

function yamlString(s) {
    return JSON.stringify(s);
}

function buildFrontMatter(topic) {
    const lines = ['---'];
    lines.push(`title: ${topic.title}`);
    lines.push(`slug: ${topic.slug}`);
    lines.push(`order: ${topic.order}`);
    if (topic.routes?.length) {
        lines.push(`routes: [${topic.routes.join(', ')}]`);
    } else {
        lines.push('routes: []');
    }
    if (topic.requires) lines.push(`requires: ${topic.requires}`);
    lines.push(`guideVersion: ${GUIDE_VERSION}`);
    lines.push('---');
    return lines.join('\n');
}

function processChapterBody(body, topic) {
    let t = body;
    t = linkSectionRefs(t);
    if (topic.nextSectionLink) {
        t = t.replace(
            /\(next section\)/gi,
            `([application review](${topic.nextSectionLink}))`
        );
        t = t.replace(
            /see the next section/gi,
            `see [access levels](${topic.nextSectionLink})`
        );
    }
    if (topic.slug === 'sign-in') {
        t = t.replace(
            /see the next section/gi,
            'see [access levels](/help/access-levels#access-levels)'
        );
        t = t.replace(/\(next section\)/gi, '([access levels](/help/access-levels#access-levels))');
    }
    if (topic.slug === 'waitlist') {
        t = t.replace(
            /\(next section\)/gi,
            '([application review](/help/application-review#application-review))'
        );
    }
    t = promoteStandaloneBoldHeadings(t);
    t = demoteInlineBoldHeadings(t);
    if (topic.slug === 'themes-and-phone') t = fixMergedThemes(t);
    if (topic.slug === 'getting-help') {
        t = t.replace('__CLOSING_NOTE_PLACEHOLDER__', '## A tiny closing note {#a-tiny-closing-note}\n\nExcellence, in our guiding principles, "requires continuous change and improvement." This Logistics App is part of that: same honor for our veterans, smoother tools for the people who make the flights possible.\n\nThank you for the work you do—board nights, call lists, application reviews, airport mornings, and everything in between. Fair winds, and see you on the next flight.');
    } else {
        t = t.replace('__CLOSING_NOTE_PLACEHOLDER__', '');
    }
    t = t.replace(/\n{3,}/g, '\n\n').trim();
    return t;
}

function collectImagePaths(markdown) {
    const re = /!\[[^\]]*]\(img\/([^)]+\.png)\)/g;
    const files = new Set();
    let m;
    while ((m = re.exec(markdown))) files.add(m[1]);
    return files;
}

function main() {
    const guidePath = path.join(SOURCE_DIR, 'guide-body.md');
    if (!fs.existsSync(guidePath)) {
        console.error(`Missing ${guidePath}`);
        process.exit(1);
    }

    let src = preprocessGuide(fs.readFileSync(guidePath, 'utf8'));
    src = insertFigures(src);
    src = applyPiiReplacements(src);

    const chapterEnd = /^## \d+\. /m;
    const outputs = [];

    fs.mkdirSync(IMG_OUT, { recursive: true });

    const existingMd = fs.existsSync(OUT_DIR)
        ? fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.md'))
        : [];
    for (const f of existingMd) fs.unlinkSync(path.join(OUT_DIR, f));
    if (fs.existsSync(IMG_OUT)) {
        for (const f of fs.readdirSync(IMG_OUT)) {
            if (f.endsWith('.png')) fs.unlinkSync(path.join(IMG_OUT, f));
        }
    }

    const allImages = new Set();

    for (const topic of TOPICS) {
        let body;
        if (topic.pick) {
            body = topic.pick(src);
        } else if (topic.mergeChapters) {
            const ch11 = extractChapter(src, topic.mergeChapters[0], topic.mergeChapters[1]);
            const ch12 = extractChapter(src, topic.mergeChapters[1], /^## 13\. /m);
            body = `${ch11}\n\n${ch12}`;
        } else {
            body = extractChapter(src, topic.chapter, chapterEnd);
        }
        body = processChapterBody(body, topic);
        const md = `${buildFrontMatter(topic)}\n\n# ${topic.h1}\n\n${body}\n`;
        const outPath = path.join(OUT_DIR, topic.outfile);
        fs.writeFileSync(outPath, md, 'utf8');
        const imgs = collectImagePaths(md);
        imgs.forEach((f) => allImages.add(f));
        outputs.push({ file: topic.outfile, images: imgs.size });
    }

    const imgSrcDir = path.join(SOURCE_DIR, 'img');
    let copied = 0;
    for (const file of [...allImages].sort()) {
        const from = path.join(imgSrcDir, file);
        const to = path.join(IMG_OUT, file);
        if (!fs.existsSync(from)) throw new Error(`Missing image: ${from}`);
        fs.copyFileSync(from, to);
        copied += 1;
    }

    console.log(JSON.stringify({ topics: outputs, totalImagesCopied: copied }, null, 2));
}

main();