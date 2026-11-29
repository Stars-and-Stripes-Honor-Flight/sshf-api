import { VeteranApplication } from './veteran_application.js';
import { GuardianApplication } from './guardian_application.js';
import { parseLegacyDate } from './review_application.js';

export const DEFAULT_MATCH_PROMPT_THRESHOLD = 50;

export const MATCH_WEIGHTS = Object.freeze({
    lastName: 20,
    firstName: 15,
    nickname: 12,
    birthDate: 35,
    birthDateSwapped: 20,
    streetAndZip: 30,
    phone: 35,
    email: 50
});

export const NICKNAME_GROUPS = [
    ['robert', 'bob', 'rob'],
    ['william', 'bill', 'will']
];

function isValidYmd(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
}

function stripLastName(last) {
    return String(last || '').trim().replace(/['. ]/g, '').toLowerCase();
}

function normalizeStreet(street) {
    return String(street || '')
        .toLowerCase()
        .replace(/\./g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function zip5(zip) {
    const digits = String(zip || '').replace(/\D/g, '');
    return digits.length >= 5 ? digits.slice(0, 5) : '';
}

export function usablePhoneRaw(raw) {
    const text = String(raw ?? '').trim();
    return text.length > 4 && /\d/.test(text);
}

export function foldPhoneDigits(raw) {
    let digits = String(raw ?? '').trim().replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('1')) {
        digits = digits.slice(1);
    }
    return digits;
}

export function lastNameMatchKey(lastName) {
    const key = stripLastName(lastName);
    return key || null;
}

export function phoneMatchKey(raw) {
    if (!usablePhoneRaw(raw)) {
        return null;
    }
    const digits = foldPhoneDigits(raw);
    return digits.length > 0 ? digits : null;
}

export function phoneMatchKeysFromReviewDoc(doc) {
    const keys = new Set();
    for (const raw of [doc['Primary-Phone'], doc['Mobile-Phone']]) {
        const key = phoneMatchKey(raw);
        if (key) {
            keys.add(key);
        }
    }
    return [...keys];
}

export function lastNameMatchKeyFromReviewDoc(doc) {
    return lastNameMatchKey(doc['Last-Name']);
}

export function matchPromptThreshold(env = process.env) {
    const raw = env?.MATCH_PROMPT_THRESHOLD;
    if (raw === undefined || raw === null) {
        return DEFAULT_MATCH_PROMPT_THRESHOLD;
    }
    const trimmed = String(raw).trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
        return DEFAULT_MATCH_PROMPT_THRESHOLD;
    }
    if (/^0\d+/.test(trimmed)) {
        return DEFAULT_MATCH_PROMPT_THRESHOLD;
    }
    return parseInt(trimmed, 10);
}

function typeFamily(type) {
    if (type === 'Veteran' || type === 'VeteranApp') {
        return 'veteran';
    }
    if (type === 'Guardian' || type === 'GuardianApp') {
        return 'guardian';
    }
    return '';
}

function firstNameNames(first, nickname) {
    const primary = String(first || '').trim();
    const names = [];
    if (primary) {
        names.push(primary);
    }
    const nick = String(nickname || '').trim();
    if (nick) {
        names.push(nick);
    }
    return { primary, names };
}

function participantProfile(doc) {
    if (doc.type === 'VeteranApp' || doc.type === 'GuardianApp') {
        const ApplicationClass = doc.type === 'VeteranApp' ? VeteranApplication : GuardianApplication;
        const app = ApplicationClass.fromCouchDoc(doc);
        return {
            type: doc.type,
            family: typeFamily(doc.type),
            last: app.name.last,
            ...firstNameNames(app.name.first, app.name.nickname),
            birth: app.birth_date,
            street: app.address.street,
            zip: app.address.zip,
            phones: [app.address.phone_day, app.address.phone_mbl].filter(Boolean),
            email: app.address.email,
            displayName: `${app.name.first} ${app.name.last}`.replace(/\s+/g, ' ').trim()
        };
    }

    const name = doc.name || {};
    const address = doc.address || {};
    const type = doc.type || (name.last || name.first ? 'Veteran' : '');
    return {
        type,
        family: typeFamily(type),
        last: name.last || doc.last || '',
        ...firstNameNames(name.first || doc.first, name.nickname || doc.nickname),
        birth: doc.birth_date || '',
        street: address.street || doc.street || '',
        zip: address.zip || doc.zip || '',
        phones: [address.phone_day, address.phone_eve, address.phone_mbl].filter(usablePhoneRaw),
        email: address.email || doc.email || '',
        displayName: `${name.first || doc.first || ''} ${name.last || doc.last || ''}`.replace(/\s+/g, ' ').trim()
    };
}

function namesEquivalent(left, right) {
    const a = String(left || '').trim().toLowerCase();
    const b = String(right || '').trim().toLowerCase();
    return a.length > 0 && a === b;
}

function inSameNicknameGroup(left, right) {
    const a = left.trim().toLowerCase();
    const b = right.trim().toLowerCase();
    return NICKNAME_GROUPS.some((group) => group.includes(a) && group.includes(b));
}

function firstNameMatch(left, right) {
    const leftPrimary = left.primary || '';
    const rightPrimary = right.primary || '';
    const leftNames = left.names || [];
    const rightNames = right.names || [];

    if (namesEquivalent(leftPrimary, rightPrimary)) {
        return { weight: MATCH_WEIGHTS.firstName, reason: 'same first name' };
    }
    if (leftPrimary && rightPrimary && inSameNicknameGroup(leftPrimary, rightPrimary)) {
        return { weight: MATCH_WEIGHTS.nickname, reason: 'nickname match' };
    }

    for (const leftName of leftNames) {
        for (const rightName of rightNames) {
            const leftIsAlias = leftName !== leftPrimary;
            const rightIsAlias = rightName !== rightPrimary;
            if (!leftIsAlias && !rightIsAlias) {
                continue;
            }
            if (namesEquivalent(leftName, rightName) || inSameNicknameGroup(leftName, rightName)) {
                return { weight: MATCH_WEIGHTS.nickname, reason: 'nickname match' };
            }
        }
    }
    return null;
}

function swappedYmd(iso) {
    const parts = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!parts) {
        return null;
    }
    const year = +parts[1];
    const month = +parts[2];
    const day = +parts[3];
    if (!isValidYmd(year, day, month)) {
        return null;
    }
    return `${parts[1]}-${parts[3]}-${parts[2]}`;
}

function birthDateMatch(leftBirth, rightBirth) {
    const left = parseLegacyDate(leftBirth);
    const right = parseLegacyDate(rightBirth);
    if (!left || !right) {
        return null;
    }
    if (left === right) {
        return { weight: MATCH_WEIGHTS.birthDate, reason: 'same birth date' };
    }
    const leftSwapped = swappedYmd(left);
    const rightSwapped = swappedYmd(right);
    if ((leftSwapped && leftSwapped === right) || (rightSwapped && rightSwapped === left)) {
        return { weight: MATCH_WEIGHTS.birthDateSwapped, reason: 'birth date day and month swapped' };
    }
    return null;
}

function phoneKeys(profile) {
    const keys = new Set();
    for (const raw of profile.phones) {
        const key = phoneMatchKey(raw);
        if (key) {
            keys.add(key);
        }
    }
    return keys;
}

function phonesMatch(left, right) {
    const leftKeys = phoneKeys(left);
    const rightKeys = phoneKeys(right);
    for (const key of leftKeys) {
        if (rightKeys.has(key)) {
            return true;
        }
    }
    return false;
}

function compareCodepoints(left, right) {
    const a = String(left);
    const b = String(right);
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

export function scorePossibleMatch(application, candidate, options = {}) {
    const left = options.applicationProfile ?? participantProfile(application);
    const right = participantProfile(candidate);
    const reasons = [];
    let score = 0;

    const crossType = Boolean(left.family && right.family && left.family !== right.family);

    if (stripLastName(left.last) && stripLastName(left.last) === stripLastName(right.last)) {
        score += MATCH_WEIGHTS.lastName;
        reasons.push('same last name');
    }

    const firstMatch = firstNameMatch(left, right);
    if (firstMatch) {
        score += firstMatch.weight;
        reasons.push(firstMatch.reason);
    }

    const birthMatch = birthDateMatch(left.birth, right.birth);
    if (birthMatch) {
        score += birthMatch.weight;
        reasons.push(birthMatch.reason);
    }

    const streetLeft = normalizeStreet(left.street);
    const streetRight = normalizeStreet(right.street);
    const zipLeft = zip5(left.zip);
    const zipRight = zip5(right.zip);
    if (streetLeft && streetRight && streetLeft === streetRight && zipLeft && zipRight && zipLeft === zipRight) {
        score += MATCH_WEIGHTS.streetAndZip;
        reasons.push('same street and zip');
    }

    if (phonesMatch(left, right)) {
        score += MATCH_WEIGHTS.phone;
        reasons.push('same phone');
    }

    const emailLeft = String(left.email || '').trim().toLowerCase();
    const emailRight = String(right.email || '').trim().toLowerCase();
    if (emailLeft && emailRight && emailLeft === emailRight) {
        score += MATCH_WEIGHTS.email;
        reasons.push('same email');
    }

    if (crossType) {
        reasons.push('different record type');
    }

    return { score, reasons, crossType };
}

export function rankPossibleMatches(application, candidates, options = {}) {
    const env = options.env ?? process.env;
    const threshold = options.threshold ?? matchPromptThreshold(env);
    const limit = options.limit ?? 10;
    const applicationProfile = participantProfile(application);
    const matches = [];

    for (const candidate of candidates) {
        const doc = candidate.doc;
        const id = candidate.id ?? doc._id;
        const rightProfile = participantProfile(doc);
        const result = scorePossibleMatch(application, doc, { applicationProfile });
        if (result.score < threshold) {
            continue;
        }
        matches.push({
            source: candidate.source,
            id,
            type: rightProfile.type,
            name: rightProfile.displayName,
            score: result.score,
            reasons: result.reasons,
            crossType: result.crossType
        });
    }

    matches.sort((left, right) => {
        if (right.score !== left.score) {
            return right.score - left.score;
        }
        const byId = compareCodepoints(left.id, right.id);
        if (byId !== 0) {
            return byId;
        }
        return compareCodepoints(left.source, right.source);
    });

    return {
        threshold,
        matches: matches.slice(0, limit)
    };
}