/**
 * SSN detection and redaction helper contract (issue #174).
 *
 * utils/ssn_guard.js exports:
 * - containsSsn(value) -> boolean
 * - redactSsn(value) -> string
 */
import { expect } from 'chai';

async function loadSsnGuard() {
    let mod;
    try {
        mod = await import('../utils/ssn_guard.js');
    } catch (error) {
        expect.fail(`utils/ssn_guard.js is not implemented (${error.message})`);
    }
    expect(mod.containsSsn, 'containsSsn').to.be.a('function');
    expect(mod.redactSsn, 'redactSsn').to.be.a('function');
    return mod;
}

describe('SSN guard utility', () => {
    it('detects hyphenated, spaced, and contextual 9-digit SSNs', async () => {
        const { containsSsn } = await loadSsnGuard();
        const positives = [
            '123-45-6789',
            'veteran with ssn 123-45-6789 on flight',
            '123 45 6789',
            'SSN 123456789',
            'social security: 123456789',
            'ss# 123456789',
            'SS # 987654321'
        ];
        for (const sample of positives) {
            expect(containsSsn(sample), sample).to.equal(true);
        }
    });

    it('does not flag phone numbers, ZIP codes, dates, or flight names', async () => {
        const { containsSsn } = await loadSsnGuard();
        const negatives = [
            '',
            'veterans from Racine on the November flight',
            '262-555-0100',
            '2625550100',
            '53403',
            '53403-1234',
            '2024-03-10',
            'F23',
            '123456789', // bare 9-digit number without SSN context or separators
            null,
            undefined,
            123456789
        ];
        for (const sample of negatives) {
            expect(containsSsn(sample), String(sample)).to.equal(false);
        }
    });

    it('redacts SSNs with [REDACTED_SSN] while preserving surrounding text', async () => {
        const { redactSsn } = await loadSsnGuard();
        expect(redactSsn('find 123-45-6789 now')).to.equal('find [REDACTED_SSN] now');
        expect(redactSsn('find 123 45 6789 now')).to.equal('find [REDACTED_SSN] now');
        const contextual = redactSsn('social security: 123456789');
        expect(contextual).to.include('[REDACTED_SSN]');
        expect(contextual).to.not.include('123456789');
        expect(redactSsn('phone 262-555-0100')).to.equal('phone 262-555-0100');
        expect(redactSsn(null)).to.equal('');
        expect(redactSsn(undefined)).to.equal('');
    });
});
