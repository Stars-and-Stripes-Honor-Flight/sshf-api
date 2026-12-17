/**
 * Structured Cloud Logging audit helper contract (issue #174).
 *
 * utils/ai_audit.js exports:
 * - logAiAuditEvent(eventPayload, options?)
 */
import { expect } from 'chai';

async function loadAudit() {
    let mod;
    try {
        mod = await import('../utils/ai_audit.js');
    } catch (error) {
        expect.fail(`utils/ai_audit.js is not implemented (${error.message})`);
    }
    expect(mod.logAiAuditEvent, 'logAiAuditEvent').to.be.a('function');
    return mod;
}

describe('AI audit logging utility', () => {
    it('emits a single JSON line with expected fields and SSN-scrubbed question', async () => {
        const { logAiAuditEvent } = await loadAudit();
        const lines = [];

        const entry = logAiAuditEvent({
            event: 'ai_search_interpret',
            userEmail: 'volunteer@example.org',
            question: 'find veteran 123-45-6789 in Racine',
            structured: {
                types: ['Veteran'],
                text: '',
                conditions: [{ field: 'address.city', op: 'equals', value: 'Racine' }]
            },
            droppedCount: 0,
            outcome: 'success',
            model: 'gemini-2.5-flash',
            promptTokens: 1500,
            outputTokens: 120,
            thoughtsTokens: 0,
            estimatedCostUsd: 0.00075,
            latencyMs: 412,
            // Sensitive keys that must never appear in audit logs:
            authorization: 'Bearer secret-token',
            headers: { cookie: 'AuthSession=secret' },
            token: 'secret-token',
            rows: [{ id: 'v1', name: 'Private Name' }]
        }, {
            log: (line) => lines.push(line)
        });

        expect(lines).to.have.length(1);
        const parsed = JSON.parse(lines[0]);
        expect(parsed).to.deep.equal(entry);
        expect(parsed.severity).to.equal('INFO');
        expect(parsed.event).to.equal('ai_search_interpret');
        expect(parsed.userEmail).to.equal('volunteer@example.org');
        expect(parsed.question).to.include('[REDACTED_SSN]');
        expect(parsed.question).to.not.include('123-45-6789');
        expect(parsed.structured).to.be.an('object');
        expect(parsed.droppedCount).to.equal(0);
        expect(parsed.outcome).to.equal('success');
        expect(parsed.model).to.equal('gemini-2.5-flash');
        expect(parsed.promptTokens).to.equal(1500);
        expect(parsed.outputTokens).to.equal(120);
        expect(parsed.thoughtsTokens).to.equal(0);
        expect(parsed.estimatedCostUsd).to.equal(0.00075);
        expect(parsed.latencyMs).to.equal(412);
        expect(parsed.timestamp).to.be.a('string');

        const serialized = lines[0];
        expect(serialized).to.not.include('secret-token');
        expect(serialized).to.not.include('AuthSession');
        expect(serialized).to.not.include('Private Name');
        expect(parsed).to.not.have.property('authorization');
        expect(parsed).to.not.have.property('headers');
        expect(parsed).to.not.have.property('token');
        expect(parsed).to.not.have.property('rows');
    });
});
