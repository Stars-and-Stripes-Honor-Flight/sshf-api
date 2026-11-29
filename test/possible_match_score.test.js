/**
 * Possible-match scorer (issue #173). Tests only — the module is not
 * implemented yet.
 *
 * Pinned module: models/possible_match_score.js
 *   DEFAULT_MATCH_PROMPT_THRESHOLD === 50
 *   MATCH_WEIGHTS = {
 *     lastName: 20, firstName: 15, nickname: 12, birthDate: 35,
 *     birthDateSwapped: 20, streetAndZip: 30, phone: 35, email: 50
 *   }
 *   NICKNAME_GROUPS: array of lowercase name groups. Must include
 *     [robert, bob, rob] and [william, bill, will]. Comparison is
 *     bidirectional. A stored nickname (review Nickname, or
 *     name.nickname on a Veteran/Guardian) is an extra first name.
 *     Matching it to the other side's first name or stored nickname,
 *     exactly or through NICKNAME_GROUPS, scores 12 and does not stack
 *     with an exact first name.
 *   matchPromptThreshold(env = process.env) -> number
 *   scorePossibleMatch(application, candidate) ->
 *     { score, reasons, crossType }
 *   rankPossibleMatches(application, candidates, options?) ->
 *     { threshold, matches }
 *     candidates: [{ source: 'main'|'review', id?, doc }]
 *     options: { threshold?, limit? (default 10), env? }
 *     matches: [{ source, id, type, name, score, reasons, crossType }]
 *     keep score >= threshold, sort score desc then id asc then source asc.
 *
 * Review documents (VeteranApp / GuardianApp, legacy field names) are
 * normalized with ReviewApplication.fromCouchDoc. Dates go through
 * parseLegacyDate. Logistics documents (Veteran / Guardian) are read
 * from name, address, and birth_date.
 *
 * Reason strings, in this order when they apply:
 *   same last name, same first name | nickname match,
 *   same birth date | birth date day and month swapped,
 *   same street and zip, same phone, same email, different record type
 * Exact first name and nickname do not both apply. Exact birth date and
 * a day/month swap do not both apply. crossType is true when the veteran
 * vs guardian family differs (VeteranApp/Veteran vs GuardianApp/Guardian)
 * and adds no points.
 *
 * Phone digits drop one leading 1 only when that leaves 10 digits.
 * 1-414-555-1234 matches 414-555-1234. A 10-digit number is unchanged,
 * including one that already starts with 1. Any other length is unchanged.
 */
import { expect } from 'chai';

const WEIGHTS = {
    lastName: 20,
    firstName: 15,
    nickname: 12,
    birthDate: 35,
    birthDateSwapped: 20,
    streetAndZip: 30,
    phone: 35,
    email: 50
};

async function loadScorer() {
    let mod;
    try {
        mod = await import('../models/possible_match_score.js');
    } catch (error) {
        expect.fail(
            `models/possible_match_score.js must export the possible-match scorer (${error.message})`
        );
    }
    expect(mod.scorePossibleMatch, 'scorePossibleMatch').to.be.a('function');
    expect(mod.rankPossibleMatches, 'rankPossibleMatches').to.be.a('function');
    expect(mod.matchPromptThreshold, 'matchPromptThreshold').to.be.a('function');
    return mod;
}

function reviewApp(fields = {}) {
    return {
        _id: 'app-1',
        type: 'VeteranApp',
        app_status: 'New',
        'First-Name': '',
        'Last-Name': '',
        ...fields
    };
}

function person(fields = {}) {
    return {
        _id: fields._id || 'vet-1',
        type: fields.type || 'Veteran',
        name: {
            first: fields.first || '',
            middle: fields.middle || '',
            last: fields.last || '',
            nickname: fields.nickname || ''
        },
        birth_date: fields.birth_date || '',
        address: {
            street: fields.street || '',
            zip: fields.zip || '',
            phone_day: fields.phone_day || '',
            phone_eve: fields.phone_eve || '',
            phone_mbl: fields.phone_mbl || '',
            email: fields.email || ''
        }
    };
}

function wrapped(source, doc, id = doc._id) {
    return { source, id, doc };
}

describe('possible match score', () => {
    const originalThreshold = process.env.MATCH_PROMPT_THRESHOLD;

    beforeEach(() => {
        delete process.env.MATCH_PROMPT_THRESHOLD;
    });

    after(() => {
        if (originalThreshold === undefined) {
            delete process.env.MATCH_PROMPT_THRESHOLD;
        } else {
            process.env.MATCH_PROMPT_THRESHOLD = originalThreshold;
        }
    });

    describe('exports', () => {
        it('pins the weights, default threshold, and nickname groups', async () => {
            const mod = await loadScorer();
            expect(mod.DEFAULT_MATCH_PROMPT_THRESHOLD).to.equal(50);
            expect(mod.MATCH_WEIGHTS).to.deep.equal(WEIGHTS);

            expect(mod.NICKNAME_GROUPS).to.be.an('array').that.is.not.empty;
            const groups = mod.NICKNAME_GROUPS.map((group) => (
                group.map((name) => String(name).toLowerCase())
            ));
            const hasGroup = (names) => groups.some((group) => (
                names.every((name) => group.includes(name))
            ));
            expect(hasGroup(['robert', 'bob', 'rob']), 'robert/bob/rob').to.equal(true);
            expect(hasGroup(['william', 'bill', 'will']), 'william/bill/will').to.equal(true);
        });

        it('trims last-name and phone keys the same way the scorer compares them', async () => {
            const mod = await loadScorer();
            expect(mod.lastNameMatchKey('\tO\'Brien\u00A0')).to.equal('obrien');
            expect(mod.phoneMatchKey('\t(608) 555-1234\u00A0')).to.equal('6085551234');
            expect(mod.phoneMatchKey(6085551234)).to.equal('6085551234');
        });
    });

    describe('scorePossibleMatch', () => {
        const cases = [
            {
                title: 'scores an exact last name after the all_by_name punctuation strip',
                application: reviewApp({ 'Last-Name': "O'Brien" }),
                candidate: person({ last: 'Obrien' }),
                score: WEIGHTS.lastName,
                reasons: ['same last name'],
                crossType: false
            },
            {
                title: 'trims tab and non-breaking space from last names before comparing',
                application: reviewApp({ 'Last-Name': '\tO\'Brien\u00A0' }),
                candidate: person({ last: 'Obrien' }),
                score: WEIGHTS.lastName,
                reasons: ['same last name'],
                crossType: false
            },
            {
                title: 'trims tab and non-breaking space from phones before comparing',
                application: reviewApp({ 'Primary-Phone': '\t(608) 555-1234\u00A0' }),
                candidate: person({ phone_day: '6085551234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'lowercases last names and strips periods and spaces',
                application: reviewApp({ 'Last-Name': 'A. B. SMITH' }),
                candidate: person({ last: 'absmith' }),
                score: WEIGHTS.lastName,
                reasons: ['same last name'],
                crossType: false
            },
            {
                title: 'keeps hyphens in last names',
                application: reviewApp({ 'Last-Name': 'Smith-Jones' }),
                candidate: person({ last: 'SmithJones' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'scores an exact first name and does not also add a nickname',
                application: reviewApp({ 'First-Name': 'Robert' }),
                candidate: person({ first: 'robert' }),
                score: WEIGHTS.firstName,
                reasons: ['same first name'],
                crossType: false
            },
            {
                title: 'trims first names before an exact comparison',
                application: reviewApp({ 'First-Name': ' Robert ' }),
                candidate: person({ first: 'Robert' }),
                score: WEIGHTS.firstName,
                reasons: ['same first name'],
                crossType: false
            },
            {
                title: 'scores Robert/Bob as a nickname and not as an exact first name',
                application: reviewApp({ 'First-Name': 'Robert' }),
                candidate: person({ first: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores Bob/Robert as the same nickname match',
                application: reviewApp({ 'First-Name': 'Bob' }),
                candidate: person({ first: 'Robert' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores Robert/Rob as a nickname match',
                application: reviewApp({ 'First-Name': 'Robert' }),
                candidate: person({ first: 'Rob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores Rob/Bob as a nickname match',
                application: reviewApp({ 'First-Name': 'Rob' }),
                candidate: person({ first: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores William/Bill as a nickname match',
                application: reviewApp({ 'First-Name': 'William' }),
                candidate: person({ first: 'Bill' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores Bill/Will as a nickname match',
                application: reviewApp({ 'First-Name': 'Bill' }),
                candidate: person({ first: 'Will' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores Will/William as a nickname match',
                application: reviewApp({ 'First-Name': 'Will' }),
                candidate: person({ first: 'William' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores WILL/william as a nickname match',
                application: reviewApp({ 'First-Name': 'WILL' }),
                candidate: person({ first: 'william' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores william/WILL as the same nickname match',
                application: reviewApp({ 'First-Name': 'william' }),
                candidate: person({ first: 'WILL' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores WILL/will as an exact first name',
                application: reviewApp({ 'First-Name': 'WILL' }),
                candidate: person({ first: 'will' }),
                score: WEIGHTS.firstName,
                reasons: ['same first name'],
                crossType: false
            },
            {
                title: 'scores will/WILL as an exact first name',
                application: reviewApp({ 'First-Name': 'will' }),
                candidate: person({ first: 'WILL' }),
                score: WEIGHTS.firstName,
                reasons: ['same first name'],
                crossType: false
            },
            {
                title: 'scores Bill/William ignoring case',
                application: reviewApp({ 'First-Name': 'BILL' }),
                candidate: person({ first: 'william' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'does not treat unrelated first names as nicknames',
                application: reviewApp({ 'First-Name': 'Robert' }),
                candidate: person({ first: 'William' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'scores stored nicknames as aliases of first names in both directions',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Bob' }),
                candidate: person({ first: 'Bob', nickname: 'Xavier' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores an application stored nickname against the candidate first name',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Bob' }),
                candidate: person({ first: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores a candidate stored nickname against the application first name',
                application: reviewApp({ 'First-Name': 'Bob' }),
                candidate: person({ first: 'Xavier', nickname: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores equal stored nicknames when the first names differ',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Skip' }),
                candidate: person({ first: 'William', nickname: 'Skip' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores a stored nickname through the nickname table against a first name',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Bob' }),
                candidate: person({ first: 'Robert' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores a first name through the nickname table against a stored nickname',
                application: reviewApp({ 'First-Name': 'Robert' }),
                candidate: person({ first: 'Xavier', nickname: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores stored nicknames through the nickname table',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Bill' }),
                candidate: person({ first: 'Ann', nickname: 'William' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores stored nicknames through the nickname table in the other direction',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'William' }),
                candidate: person({ first: 'Ann', nickname: 'Will' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'does not stack a stored nickname with an exact first name',
                application: reviewApp({ 'First-Name': 'Robert', Nickname: 'Bob' }),
                candidate: person({ first: 'Robert', nickname: 'William' }),
                score: WEIGHTS.firstName,
                reasons: ['same first name'],
                crossType: false
            },
            {
                title: 'does not add a second nickname score when the table and a stored nickname both match',
                application: reviewApp({ 'First-Name': 'Robert', Nickname: 'Bill' }),
                candidate: person({ first: 'Bob', nickname: 'William' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'ignores a missing application nickname',
                application: reviewApp({ 'First-Name': 'Xavier' }),
                candidate: person({ first: 'William', nickname: 'Bob' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'ignores a missing candidate nickname',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Bob' }),
                candidate: person({ first: 'William' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'ignores an empty or blank stored nickname',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: '' }),
                candidate: person({ first: 'William', nickname: '   ' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'scores a blank first name plus nickname Bob against first name Bob as a nickname',
                application: reviewApp({ 'First-Name': '', Nickname: 'Bob' }),
                candidate: person({ first: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores a blank candidate first name plus nickname Bob against first name Bob as a nickname',
                application: reviewApp({ 'First-Name': 'Bob' }),
                candidate: person({ first: '', nickname: 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'trims a stored nickname before matching it to a first name',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: ' Bob ' }),
                candidate: person({ first: 'bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores a review candidate Nickname through fromCouchDoc',
                application: reviewApp({ 'First-Name': 'Xavier', Nickname: 'Bob' }),
                candidate: reviewApp({
                    _id: 'app-9',
                    'First-Name': 'William',
                    Nickname: 'Bob'
                }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores a logistics application nickname against a review first name',
                application: person({ _id: 'app-1', type: 'Veteran', first: 'Xavier', nickname: 'Bob' }),
                candidate: reviewApp({ _id: 'app-9', 'First-Name': 'Bob' }),
                score: WEIGHTS.nickname,
                reasons: ['nickname match'],
                crossType: false
            },
            {
                title: 'scores an exact birth date parsed from a legacy review date',
                application: reviewApp({ 'Date-Of-Birth': '05/17/1948' }),
                candidate: person({ birth_date: '1948-05-17' }),
                score: WEIGHTS.birthDate,
                reasons: ['same birth date'],
                crossType: false
            },
            {
                title: 'scores a day/month swap below an exact birth date',
                application: reviewApp({ 'Date-Of-Birth': '05/06/1948' }),
                candidate: person({ birth_date: '1948-06-05' }),
                score: WEIGHTS.birthDateSwapped,
                reasons: ['birth date day and month swapped'],
                crossType: false
            },
            {
                title: 'scores a swapped legacy date in either direction',
                application: reviewApp({ 'Date-Of-Birth': '06/05/1948' }),
                candidate: person({ birth_date: '05/06/1948' }),
                score: WEIGHTS.birthDateSwapped,
                reasons: ['birth date day and month swapped'],
                crossType: false
            },
            {
                title: 'treats a date whose day and month are equal as exact',
                application: reviewApp({ 'Date-Of-Birth': '05/05/1948' }),
                candidate: person({ birth_date: '1948-05-05' }),
                score: WEIGHTS.birthDate,
                reasons: ['same birth date'],
                crossType: false
            },
            {
                title: 'ignores an invalid legacy date',
                application: reviewApp({ 'Date-Of-Birth': '02/31/1948' }),
                candidate: person({ birth_date: '1948-02-31' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'ignores a swapped month that is not a real date',
                application: reviewApp({ 'Date-Of-Birth': '05/17/1948' }),
                candidate: person({ birth_date: '1948-17-05' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'does not score two different valid birth dates',
                application: reviewApp({ 'Date-Of-Birth': '05/17/1948' }),
                candidate: person({ birth_date: '1949-06-18' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'ignores a missing birth date',
                application: reviewApp({ 'Date-Of-Birth': '05/06/1948' }),
                candidate: person({}),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'scores street and zip together',
                application: reviewApp({ Street: '123  Main   St.', Zip: ' 53703 ' }),
                candidate: person({ street: '123 main st', zip: '53703-1234' }),
                score: WEIGHTS.streetAndZip,
                reasons: ['same street and zip'],
                crossType: false
            },
            {
                title: 'does not score a zip without the same street',
                application: reviewApp({ Street: '9 Oak Ave', Zip: '53703' }),
                candidate: person({ street: '123 Main St', zip: '53703' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'does not score a street without the same zip',
                application: reviewApp({ Street: '123 Main St', Zip: '53703' }),
                candidate: person({ street: '123 Main St', zip: '53704' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'does not score a zip shorter than five digits',
                application: reviewApp({ Street: '123 Main St', Zip: '5370' }),
                candidate: person({ street: '123 Main St', zip: '53703' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'scores any one shared phone once',
                application: reviewApp({
                    'Primary-Phone': '(608) 555-1234',
                    'Mobile-Phone': '608.555.9999'
                }),
                candidate: person({
                    phone_day: '608-555-0000',
                    phone_eve: '6085551234',
                    phone_mbl: '608-555-9999'
                }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'does not score a different phone',
                application: reviewApp({ 'Primary-Phone': '608-555-1234' }),
                candidate: person({ phone_day: '608-555-1235' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'does not score the emergency contact phone',
                application: reviewApp({ 'Emergency-Contact-Phone': '608-555-1234' }),
                candidate: person({ phone_day: '608-555-1234' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'folds one leading 1 from an 11-digit phone',
                application: reviewApp({ 'Primary-Phone': '1-414-555-1234' }),
                candidate: person({ phone_day: '414-555-1234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'folds an 11-digit leading 1 on the candidate phone',
                application: reviewApp({ 'Mobile-Phone': '4145551234' }),
                candidate: person({ phone_mbl: '1-414-555-1234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'matches two 11-digit phones that both fold to the same 10 digits',
                application: reviewApp({ 'Primary-Phone': '1-414-555-1234' }),
                candidate: person({ phone_eve: '14145551234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'leaves a 10-digit phone unchanged, including one that starts with 1',
                application: reviewApp({ 'Primary-Phone': '1555550100' }),
                candidate: person({ phone_day: '155-555-0100' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'does not strip a leading 1 from a 10-digit phone',
                application: reviewApp({ 'Primary-Phone': '1555550100' }),
                candidate: person({ phone_day: '555550100' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'leaves an 11-digit phone that does not start with 1 unchanged',
                application: reviewApp({ 'Primary-Phone': '2-414-555-1234' }),
                candidate: person({ phone_day: '24145551234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'does not fold an 11-digit phone that does not start with 1',
                application: reviewApp({ 'Primary-Phone': '2-414-555-1234' }),
                candidate: person({ phone_day: '414-555-1234' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'leaves a 12-digit phone unchanged even when it starts with 1',
                application: reviewApp({ 'Primary-Phone': '114145551234' }),
                candidate: person({ phone_day: '14145551234' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'matches a 12-digit phone only to the same digits',
                application: reviewApp({ 'Primary-Phone': '1-141-455-51234' }),
                candidate: person({ phone_day: '114145551234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'leaves a phone shorter than 11 digits unchanged',
                application: reviewApp({ 'Primary-Phone': '555-1234' }),
                candidate: person({ phone_day: '5551234' }),
                score: WEIGHTS.phone,
                reasons: ['same phone'],
                crossType: false
            },
            {
                title: 'does not fold a phone shorter than 11 digits that starts with 1',
                application: reviewApp({ 'Primary-Phone': '15551234' }),
                candidate: person({ phone_day: '5551234' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'scores an email alone at the default threshold',
                application: reviewApp({ from_email: ' Ann@Example.com ' }),
                candidate: person({ email: 'ann@example.com', first: 'Zoe', last: 'Zee' }),
                score: WEIGHTS.email,
                reasons: ['same email'],
                crossType: false
            },
            {
                title: 'scores first and last name only at 35',
                application: reviewApp({ 'First-Name': 'Robert', 'Last-Name': 'Smith' }),
                candidate: person({ first: 'Robert', last: 'Smith' }),
                score: WEIGHTS.lastName + WEIGHTS.firstName,
                reasons: ['same last name', 'same first name'],
                crossType: false
            },
            {
                title: 'adds every matching field without capping at 100',
                application: reviewApp({
                    'First-Name': 'Robert',
                    'Last-Name': "O'Brien",
                    'Date-Of-Birth': '05/17/1948',
                    Street: '123 Main St',
                    Zip: '53703',
                    'Primary-Phone': '(608) 555-1234',
                    from_email: 'rob@example.com'
                }),
                candidate: person({
                    first: 'Bob',
                    last: 'Obrien',
                    birth_date: '1948-05-17',
                    street: '123 Main St.',
                    zip: '53703-1234',
                    phone_eve: '6085551234',
                    email: 'ROB@example.com'
                }),
                score: WEIGHTS.lastName + WEIGHTS.nickname + WEIGHTS.birthDate
                    + WEIGHTS.streetAndZip + WEIGHTS.phone + WEIGHTS.email,
                reasons: [
                    'same last name',
                    'nickname match',
                    'same birth date',
                    'same street and zip',
                    'same phone',
                    'same email'
                ],
                crossType: false
            },
            {
                title: 'flags VeteranApp against Guardian',
                application: reviewApp({ type: 'VeteranApp', from_email: 'a@b.co' }),
                candidate: person({ type: 'Guardian', email: 'a@b.co' }),
                score: WEIGHTS.email,
                reasons: ['same email', 'different record type'],
                crossType: true
            },
            {
                title: 'flags GuardianApp against Veteran',
                application: reviewApp({ type: 'GuardianApp', from_email: 'a@b.co' }),
                candidate: person({ type: 'Veteran', email: 'a@b.co' }),
                score: WEIGHTS.email,
                reasons: ['same email', 'different record type'],
                crossType: true
            },
            {
                title: 'does not flag VeteranApp against Veteran',
                application: reviewApp({ type: 'VeteranApp' }),
                candidate: person({ type: 'Veteran' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'does not flag an unknown document type',
                application: person({ _id: 'flight-1', type: 'Flight', email: 'a@b.co' }),
                candidate: person({ type: 'Other', email: 'a@b.co' }),
                score: WEIGHTS.email,
                reasons: ['same email'],
                crossType: false
            },
            {
                title: 'does not flag GuardianApp against Guardian',
                application: reviewApp({ type: 'GuardianApp' }),
                candidate: person({ type: 'Guardian' }),
                score: 0,
                reasons: [],
                crossType: false
            },
            {
                title: 'flags VeteranApp against GuardianApp',
                application: reviewApp({ type: 'VeteranApp' }),
                candidate: reviewApp({
                    _id: 'app-2',
                    type: 'GuardianApp',
                    'First-Name': 'Zoe'
                }),
                score: 0,
                reasons: ['different record type'],
                crossType: true
            },
            {
                title: 'scores a legacy review candidate through fromCouchDoc',
                application: reviewApp({ from_email: 'a@b.co', 'First-Name': 'Ann', 'Last-Name': 'Lee' }),
                candidate: reviewApp({
                    _id: 'app-9',
                    type: 'VeteranApp',
                    'First-Name': 'Ann',
                    'Middle-Name': 'Q',
                    'Last-Name': 'Lee',
                    from_email: 'A@B.CO'
                }),
                score: WEIGHTS.lastName + WEIGHTS.firstName + WEIGHTS.email,
                reasons: ['same last name', 'same first name', 'same email'],
                crossType: false
            },
            {
                title: 'scores nothing when both sides are missing the compared fields',
                application: reviewApp(),
                candidate: person(),
                score: 0,
                reasons: [],
                crossType: false
            }
        ];

        for (const row of cases) {
            it(row.title, async () => {
                const { scorePossibleMatch } = await loadScorer();
                const application = structuredClone(row.application);
                const candidate = structuredClone(row.candidate);
                const result = scorePossibleMatch(application, candidate);
                expect(result).to.deep.equal({
                    score: row.score,
                    reasons: row.reasons,
                    crossType: row.crossType
                });
                expect(application).to.deep.equal(row.application);
                expect(candidate).to.deep.equal(row.candidate);
            });
        }
    });

    describe('matchPromptThreshold', () => {
        const thresholdCases = [
            ['unset', undefined, 50],
            ['empty', '', 50],
            ['blank', '   ', 50],
            ['non-numeric', 'nope', 50],
            ['negative', '-1', 50],
            ['fraction', '50.5', 50],
            ['exponent', '1e2', 50],
            ['leading zero', '00', 50],
            ['zero', '0', 0],
            ['trimmed', ' 40 ', 40],
            ['one hundred', '100', 100]
        ];

        for (const [title, raw, expected] of thresholdCases) {
            it(`uses ${expected} when MATCH_PROMPT_THRESHOLD is ${title}`, async () => {
                const { matchPromptThreshold } = await loadScorer();
                const env = {};
                if (raw !== undefined) {
                    env.MATCH_PROMPT_THRESHOLD = raw;
                }
                expect(matchPromptThreshold(env)).to.equal(expected);
            });
        }

        it('reads process.env when no env object is passed', async () => {
            const { matchPromptThreshold } = await loadScorer();
            process.env.MATCH_PROMPT_THRESHOLD = '40';
            expect(matchPromptThreshold()).to.equal(40);
        });
    });

    describe('rankPossibleMatches', () => {
        it('drops last-name-only and first-plus-last under the default threshold', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ 'First-Name': 'Robert', 'Last-Name': 'Smith' });
            const ranked = rankPossibleMatches(application, [
                wrapped('main', person({ _id: 'last-only', last: 'Smith', first: 'Xavier' })),
                wrapped('main', person({ _id: 'both-names', last: 'Smith', first: 'Robert' }))
            ], { env: {} });

            expect(ranked).to.deep.equal({ threshold: 50, matches: [] });
        });

        it('keeps an email-only match at the default threshold', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ from_email: 'a@b.co', 'First-Name': 'Ann', 'Last-Name': 'Lee' });
            const ranked = rankPossibleMatches(application, [
                wrapped('main', person({
                    _id: 'mail',
                    first: 'Zoe',
                    last: 'Ng',
                    email: 'a@b.co'
                }))
            ], { env: {} });

            expect(ranked).to.deep.equal({
                threshold: 50,
                matches: [{
                    source: 'main',
                    id: 'mail',
                    type: 'Veteran',
                    name: 'Zoe Ng',
                    score: WEIGHTS.email,
                    reasons: ['same email'],
                    crossType: false
                }]
            });
        });

        it('uses an explicit threshold over the environment', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ 'Last-Name': 'Smith' });
            const candidates = [
                wrapped('main', person({ _id: 'last-only', last: 'Smith' }))
            ];

            const included = rankPossibleMatches(application, candidates, {
                threshold: 20,
                env: { MATCH_PROMPT_THRESHOLD: '100' }
            });
            expect(included.threshold).to.equal(20);
            expect(included.matches.map((match) => match.id)).to.deep.equal(['last-only']);

            const excluded = rankPossibleMatches(application, candidates, { threshold: 21 });
            expect(excluded).to.deep.equal({ threshold: 21, matches: [] });
        });

        it('honors MATCH_PROMPT_THRESHOLD from options.env', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ 'First-Name': 'Robert', 'Last-Name': 'Smith' });
            const candidates = [
                wrapped('main', person({ _id: 'names', first: 'Robert', last: 'Smith' }))
            ];

            const at35 = rankPossibleMatches(application, candidates, {
                env: { MATCH_PROMPT_THRESHOLD: '35' }
            });
            expect(at35.threshold).to.equal(35);
            expect(at35.matches.map((match) => match.id)).to.deep.equal(['names']);
            expect(at35.matches[0].score).to.equal(35);

            const at36 = rankPossibleMatches(application, candidates, {
                env: { MATCH_PROMPT_THRESHOLD: '36' }
            });
            expect(at36).to.deep.equal({ threshold: 36, matches: [] });
        });

        it('sorts by score descending, then id, then source, and caps at 10', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({
                'Last-Name': 'Smith',
                from_email: 'a@b.co',
                'Primary-Phone': '608-555-0100'
            });
            const emailDoc = (id, extra = {}) => person({
                _id: id,
                last: 'Smith',
                email: 'a@b.co',
                ...extra
            });
            const candidates = [
                wrapped('review', emailDoc('a08')),
                wrapped('review', emailDoc('a09')),
                wrapped('main', emailDoc('z03', { phone_day: '608-555-0100' })),
                wrapped('main', emailDoc('a01')),
                wrapped('main', emailDoc('z01', { phone_day: '608-555-0100' })),
                wrapped('main', emailDoc('a02')),
                wrapped('main', emailDoc('a03')),
                wrapped('main', emailDoc('a04')),
                wrapped('main', emailDoc('a05')),
                wrapped('main', emailDoc('a06')),
                wrapped('main', emailDoc('a07')),
                wrapped('review', emailDoc('z02', { phone_mbl: '(608) 555-0100' })),
                wrapped('main', person({ _id: 'below', last: 'Smith' }))
            ];

            const ranked = rankPossibleMatches(application, candidates, { env: {} });
            expect(ranked.threshold).to.equal(50);
            expect(ranked.matches.map((match) => match.id)).to.deep.equal([
                'z01', 'z02', 'z03', 'a01', 'a02', 'a03', 'a04', 'a05', 'a06', 'a07'
            ]);
            expect(ranked.matches.map((match) => match.score)).to.deep.equal([
                105, 105, 105, 70, 70, 70, 70, 70, 70, 70
            ]);
            expect(ranked.matches[0].source).to.equal('main');
            expect(ranked.matches[1].source).to.equal('review');
            expect(ranked.matches[2].source).to.equal('main');
        });

        it('orders the same id by source when scores tie', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ from_email: 'a@b.co' });
            const doc = person({ _id: 'shared', email: 'a@b.co' });
            const ranked = rankPossibleMatches(application, [
                wrapped('review', { ...doc, type: 'Veteran' }),
                wrapped('main', doc)
            ], { env: {} });

            expect(ranked.matches.map((match) => match.source)).to.deep.equal(['main', 'review']);
            expect(ranked.matches.map((match) => match.id)).to.deep.equal(['shared', 'shared']);
        });

        it('uses doc._id when the candidate id is omitted and keeps an explicit id', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ from_email: 'a@b.co' });
            const ranked = rankPossibleMatches(application, [
                { source: 'main', doc: person({ _id: 'from-doc', email: 'a@b.co' }) },
                {
                    source: 'review',
                    id: 'explicit',
                    doc: person({ _id: 'ignored', email: 'a@b.co' })
                }
            ], { env: {} });

            expect(ranked.matches.map((match) => [match.source, match.id])).to.deep.equal([
                ['review', 'explicit'],
                ['main', 'from-doc']
            ]);
        });

        it('uses the candidate display name without the middle name', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ from_email: 'a@b.co' });
            const ranked = rankPossibleMatches(application, [
                wrapped('review', reviewApp({
                    _id: 'app-9',
                    'First-Name': 'Robert',
                    'Middle-Name': 'Q',
                    'Last-Name': 'Smith',
                    from_email: 'a@b.co'
                }))
            ], { env: {} });

            expect(ranked.matches[0].name).to.equal('Robert Smith');
            expect(ranked.matches[0].type).to.equal('VeteranApp');
        });

        it('returns an empty match list for no candidates', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const ranked = rankPossibleMatches(reviewApp(), [], { env: {} });
            expect(ranked).to.deep.equal({ threshold: 50, matches: [] });
        });

        it('honors a limit below the default of 10', async () => {
            const { rankPossibleMatches } = await loadScorer();
            const application = reviewApp({ from_email: 'a@b.co' });
            const candidates = ['c', 'a', 'b'].map((id) => (
                wrapped('main', person({ _id: id, email: 'a@b.co' }))
            ));
            const ranked = rankPossibleMatches(application, candidates, { limit: 2, env: {} });
            expect(ranked.matches.map((match) => match.id)).to.deep.equal(['a', 'b']);
        });
    });

    describe('coverage edges', () => {
        it('folds a null or omitted phone to an empty digit string', async () => {
            const { foldPhoneDigits } = await loadScorer();
            expect(foldPhoneDigits(null)).to.equal('');
            expect(foldPhoneDigits(undefined)).to.equal('');
            expect(foldPhoneDigits()).to.equal('');
        });

        it('scores a logistics record that has no name object', async () => {
            const { scorePossibleMatch } = await loadScorer();
            const result = scorePossibleMatch(
                reviewApp({ from_email: 'a@b.co' }),
                { _id: 'flat', type: 'Veteran', email: 'a@b.co' }
            );
            expect(result).to.deep.equal({
                score: WEIGHTS.email,
                reasons: ['same email'],
                crossType: false
            });
        });

        it('treats a typeless record with a name as a veteran', async () => {
            const { scorePossibleMatch } = await loadScorer();
            const result = scorePossibleMatch(
                reviewApp({ from_email: 'a@b.co' }),
                {
                    _id: 'typeless',
                    name: { first: 'Ann', last: 'Lee' },
                    address: { email: 'a@b.co' }
                }
            );
            expect(result.crossType).to.equal(false);
            expect(result.score).to.equal(WEIGHTS.email);
            expect(result.reasons).to.deep.equal(['same email']);
        });

        it('does not assign a family when type and name are both missing', async () => {
            const { scorePossibleMatch } = await loadScorer();
            const result = scorePossibleMatch(
                reviewApp({ from_email: 'a@b.co' }),
                { _id: 'blank', email: 'a@b.co' }
            );
            expect(result).to.deep.equal({
                score: WEIGHTS.email,
                reasons: ['same email'],
                crossType: false
            });
        });

        it('does not score a day/month swap when only the other date can swap', async () => {
            const { scorePossibleMatch } = await loadScorer();
            const result = scorePossibleMatch(
                reviewApp({ 'Date-Of-Birth': '05/17/1948' }),
                person({ birth_date: '1949-06-05' })
            );
            expect(result).to.deep.equal({ score: 0, reasons: [], crossType: false });
        });

        it('does not treat a year outside four digits as a swapped birth date', async () => {
            const { scorePossibleMatch } = await loadScorer();
            const result = scorePossibleMatch(
                reviewApp({ 'Date-Of-Birth': 'January 1, 999' }),
                person({ birth_date: 'January 1, 10000' })
            );
            expect(result).to.deep.equal({ score: 0, reasons: [], crossType: false });
        });

        it('scores from a supplied application profile that omits name lists', async () => {
            const { scorePossibleMatch } = await loadScorer();
            const result = scorePossibleMatch(
                reviewApp(),
                person({ last: 'Lee', email: 'a@b.co' }),
                {
                    applicationProfile: {
                        type: 'VeteranApp',
                        family: 'veteran',
                        last: 'Lee',
                        primary: 'Ann',
                        birth: '',
                        street: '',
                        zip: '',
                        phones: [],
                        email: 'a@b.co'
                    }
                }
            );
            expect(result).to.deep.equal({
                score: WEIGHTS.lastName + WEIGHTS.email,
                reasons: ['same last name', 'same email'],
                crossType: false
            });
        });
    });
});
