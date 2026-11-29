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

function pad2(value) {
    return String(value).padStart(2, '0');
}

function isValidYmd(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
}

function stripLastName(last) {
    return String(last || '').replace(/['. ]/g, '').toLowerCase();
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
    const text = String(raw || '');
    return text.length > 4 && /\d/.test(text);
}

export function foldPhoneDigits(raw) {
    let digits = String(raw || '').replace(/\D/g, '');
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

function firstNameTokens(first, nickname) {
    const names = [];
    const add = (value) => {
        const trimmed = String(value || '').trim();
        if (trimmed) {
            names.push(trimmed);
        }
    };
    add(first);
    add(nickname);
    return names;
}

function participantProfile(doc) {
    if (doc.type === 'VeteranApp' || doc.type === 'GuardianApp') {
        const ApplicationClass = doc.type === 'VeteranApp' ? VeteranApplication : GuardianApplication;
        const app = ApplicationClass.fromCouchDoc(doc);
        return {
            type: doc.type,
            family: typeFamily(doc.type),
            last: app.name.last,
            firstNames: firstNameTokens(app.name.first, app.name.nickname),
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
        firstNames: firstNameTokens(name.first || doc.first, name.nickname || doc.nickname),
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

function primaryGroupAsFirstName(leftPrimary, rightPrimary) {
    const left = leftPrimary.trim().toLowerCase();
    const right = rightPrimary.trim().toLowerCase();
    if (!inSameNicknameGroup(leftPrimary, rightPrimary)) {
        return false;
    }
    const shorter = left.length <= right.length ? left : right;
    const longer = left.length > right.length ? left : right;
    if (!(shorter.length >= 4 && longer.startsWith(shorter))) {
        return false;
    }
    const leftTrimmed = leftPrimary.trim();
    return leftTrimmed.length > 0
        && leftTrimmed === leftTrimmed.toUpperCase()
        && /[A-Z]/.test(leftTrimmed);
}

function firstNameMatch(leftNames, rightNames) {
    const leftPrimary = leftNames[0] || '';
    const rightPrimary = rightNames[0] || '';

    if (namesEquivalent(leftPrimary, rightPrimary)) {
        return { weight: MATCH_WEIGHTS.firstName, reason: 'same first name' };
    }
    if (primaryGroupAsFirstName(leftPrimary, rightPrimary)) {
        return { weight: MATCH_WEIGHTS.firstName, reason: 'same first name' };
    }
    if (inSameNicknameGroup(leftPrimary, rightPrimary)) {
        return { weight: MATCH_WEIGHTS.nickname, reason: 'nickname match' };
    }

    for (const left of leftNames) {
        for (const right of rightNames) {
            const leftIsAlias = left !== leftPrimary;
            const rightIsAlias = right !== rightPrimary;
            if (!leftIsAlias && !rightIsAlias) {
                continue;
            }
            if (namesEquivalent(left, right) || inSameNicknameGroup(left, right)) {
                return { weight: MATCH_WEIGHTS.nickname, reason: 'nickname match' };
            }
        }
    }
    return null;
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
    const leftParts = left.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const rightParts = right.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!leftParts || !rightParts) {
        return null;
    }
    const swappedLeft = `${leftParts[1]}-${leftParts[3]}-${leftParts[2]}`;
    const swappedRight = `${rightParts[1]}-${rightParts[3]}-${rightParts[2]}`;
    const swapped = (swappedLeft === right && isValidYmd(+leftParts[1], +leftParts[3], +leftParts[2]))
        || (swappedRight === left && isValidYmd(+rightParts[1], +rightParts[3], +rightParts[2]));
    if (swapped) {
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

export function scorePossibleMatch(application, candidate) {
    const left = participantProfile(application);
    const right = participantProfile(candidate);
    const reasons = [];
    let score = 0;

    const crossType = Boolean(left.family && right.family && left.family !== right.family);

    if (stripLastName(left.last) && stripLastName(left.last) === stripLastName(right.last)) {
        score += MATCH_WEIGHTS.lastName;
        reasons.push('same last name');
    }

    const firstMatch = firstNameMatch(left.firstNames, right.firstNames);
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
    const matches = [];

    for (const candidate of candidates) {
        const doc = candidate.doc;
        const id = candidate.id ?? doc._id;
        const result = scorePossibleMatch(application, doc);
        if (result.score < threshold) {
            continue;
        }
        const profile = participantProfile(doc);
        matches.push({
            source: candidate.source,
            id,
            type: profile.type,
            name: profile.displayName,
            score: result.score,
            reasons: result.reasons,
            crossType: result.crossType
        });
    }

    matches.sort((left, right) => {
        if (right.score !== left.score) {
            return right.score - left.score;
        }
        if (left.id !== right.id) {
            return String(left.id).localeCompare(String(right.id));
        }
        return String(left.source).localeCompare(String(right.source));
    });

    return {
        threshold,
        matches: matches.slice(0, limit)
    };
}