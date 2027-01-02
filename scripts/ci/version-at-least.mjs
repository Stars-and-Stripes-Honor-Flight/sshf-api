#!/usr/bin/env node
/**
 * Compare a Cloud Run revision tag (v1-2-3) against a minimum semver (1.2.3).
 * Exits 0 when tag >= minimum, 1 when tag < minimum, 1 with a message when invalid.
 */
const DASHED_TAG = /^v(\d+)-(\d+)-(\d+)$/;
const DOT_MINIMUM = /^(\d+)\.(\d+)\.(\d+)$/;

function fail(message) {
    process.stderr.write(`${message}\n`);
    process.exit(1);
}

function parseTuple(match) {
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compare(left, right) {
    for (let index = 0; index < 3; index += 1) {
        if (left[index] !== right[index]) {
            return left[index] - right[index];
        }
    }
    return 0;
}

const [tagRaw, minimumRaw] = process.argv.slice(2);

if (tagRaw === undefined || minimumRaw === undefined) {
    fail('Usage: node scripts/ci/version-at-least.mjs <revision-tag> <minimum-version>');
}

if (typeof tagRaw !== 'string' || tagRaw.trim() === '') {
    fail('Invalid revision tag: value must be a non-empty string like v2-4-0');
}

if (typeof minimumRaw !== 'string' || minimumRaw.trim() === '') {
    fail('Invalid minimum version: value must be a non-empty semver like 2.4.0');
}

const tag = tagRaw.trim();
const minimum = minimumRaw.trim();

const minimumMatch = minimum.match(DOT_MINIMUM);
if (!minimumMatch) {
    fail(`Invalid minimum version "${minimum}": expected semver like 2.4.0`);
}

const tagMatch = tag.match(DASHED_TAG);
if (!tagMatch) {
    fail(`Invalid revision tag "${tag}": expected dashed form like v2-4-0`);
}

const tagParts = parseTuple(tagMatch);
const minimumParts = parseTuple(minimumMatch);

if (compare(tagParts, minimumParts) < 0) {
    process.exit(1);
}

process.exit(0);