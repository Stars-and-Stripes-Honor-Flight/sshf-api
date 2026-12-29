/**
 * Full data export audit helper contract (issue #85).
 *
 * utils/export_audit.js exports:
 * - logExportAuditEvent(payload, options?)
 * - registerExportAuditSink(sink)
 * - clearExportAuditSinks()
 * - startFullDataExportAudit(event, options?)
 * - finishFullDataExportAudit(event, options?)
 *
 * These tests fail until that module exists. Reasons use fictional text.
 */
import { expect } from 'chai';

const MODULE_HREF = '../utils/export_audit.js';

async function loadAudit() {
    try {
        const mod = await import(MODULE_HREF);
        for (const name of [
            'logExportAuditEvent',
            'registerExportAuditSink',
            'clearExportAuditSinks',
            'startFullDataExportAudit',
            'finishFullDataExportAudit'
        ]) {
            expect(mod[name], `utils/export_audit.js must export ${name}`).to.be.a('function');
        }
        return mod;
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            expect.fail(
                'Missing utils/export_audit.js. Export logExportAuditEvent, '
                + 'registerExportAuditSink, clearExportAuditSinks, '
                + 'startFullDataExportAudit, and finishFullDataExportAudit.'
            );
        }
        throw error;
    }
}

const ACTOR = Object.freeze({
    email: 'alex.admin@example.org',
    name: 'Alex Admin'
});

function baseEvent(overrides = {}) {
    return {
        exportId: '11111111-2222-4333-8444-555555555555',
        actor: ACTOR,
        reason: 'Phase 1 audit fixture',
        database: 'hf-fixture',
        ...overrides
    };
}

describe('Full data export audit utility', () => {
    const originalFailOpen = process.env.FULL_EXPORT_AUDIT_FAIL_OPEN;

    afterEach(async () => {
        if (originalFailOpen === undefined) {
            delete process.env.FULL_EXPORT_AUDIT_FAIL_OPEN;
        } else {
            process.env.FULL_EXPORT_AUDIT_FAIL_OPEN = originalFailOpen;
        }
        try {
            const mod = await import(MODULE_HREF);
            if (typeof mod.clearExportAuditSinks === 'function') {
                mod.clearExportAuditSinks();
            }
        } catch {
            // Module is absent until Phase 2.
        }
    });

    it('emits single-line NOTICE JSON for started, completed, failed, and aborted', async () => {
        const { logExportAuditEvent } = await loadAudit();
        const events = [
            'full_data_export_started',
            'full_data_export_completed',
            'full_data_export_failed',
            'full_data_export_aborted'
        ];

        for (const event of events) {
            const lines = [];
            const entry = logExportAuditEvent({
                event,
                ...baseEvent(),
                counts: { veterans: 1 },
                bytesSent: 42,
                durationMs: 15,
                error: event.endsWith('failed') ? 'archive failed' : undefined,
                authorization: 'Bearer secret-token',
                cookie: 'AuthSession=secret',
                documents: [{ _id: 'vet-fixture-1', name: 'Pat Rivera' }]
            }, {
                log: (line) => lines.push(line)
            });

            expect(lines, event).to.have.length(1);
            expect(lines[0], event).to.not.include('\n');
            const parsed = JSON.parse(lines[0]);
            expect(parsed).to.deep.equal(entry);
            expect(parsed.severity).to.equal('NOTICE');
            expect(parsed.event).to.equal(event);
            expect(parsed.exportId).to.equal(baseEvent().exportId);
            expect(parsed.actor).to.deep.equal(ACTOR);
            expect(parsed.database).to.equal('hf-fixture');
            expect(parsed.timestamp).to.be.a('string');
            expect(lines[0]).to.not.include('secret-token');
            expect(lines[0]).to.not.include('AuthSession');
            expect(lines[0]).to.not.include('Pat Rivera');
            expect(parsed).to.not.have.property('authorization');
            expect(parsed).to.not.have.property('cookie');
            expect(parsed).to.not.have.property('documents');
        }
    });

    it('scrubs an SSN from the reason before logging', async () => {
        const { logExportAuditEvent } = await loadAudit();
        const lines = [];
        const entry = logExportAuditEvent({
            event: 'full_data_export_started',
            ...baseEvent({ reason: 'Board backup for 123-45-6789' })
        }, {
            log: (line) => lines.push(line)
        });

        expect(entry.reason).to.include('[REDACTED_SSN]');
        expect(entry.reason).to.not.include('123-45-6789');
        expect(lines[0]).to.not.include('123-45-6789');
    });

    it('calls recordStart before the caller continues and recordFinish afterward', async () => {
        const {
            registerExportAuditSink,
            startFullDataExportAudit,
            finishFullDataExportAudit
        } = await loadAudit();
        const order = [];
        registerExportAuditSink({
            name: 'fixture-sink',
            async recordStart() {
                order.push('start');
            },
            async recordFinish() {
                order.push('finish');
            }
        });

        const lines = [];
        await startFullDataExportAudit(baseEvent(), { log: (line) => lines.push(line) });
        order.push('data-work');
        await finishFullDataExportAudit({
            event: 'full_data_export_completed',
            ...baseEvent(),
            counts: { veterans: 1 },
            bytesSent: 10,
            durationMs: 5
        }, { log: (line) => lines.push(line) });

        expect(order).to.deep.equal(['start', 'data-work', 'finish']);
        expect(lines).to.have.length(2);
        expect(JSON.parse(lines[0]).event).to.equal('full_data_export_started');
        expect(JSON.parse(lines[1]).event).to.equal('full_data_export_completed');
    });

    it('fails closed by default when recordStart throws', async () => {
        delete process.env.FULL_EXPORT_AUDIT_FAIL_OPEN;
        const {
            registerExportAuditSink,
            startFullDataExportAudit
        } = await loadAudit();
        registerExportAuditSink({
            name: 'broken-sink',
            async recordStart() {
                throw new Error('sink unavailable');
            },
            async recordFinish() {}
        });

        const lines = [];
        let thrown = null;
        try {
            await startFullDataExportAudit(baseEvent(), { log: (line) => lines.push(line) });
        } catch (error) {
            thrown = error;
        }
        expect(thrown, 'fail-closed start throws').to.be.an('error');
        const severities = lines.map((line) => JSON.parse(line).severity);
        expect(severities).to.include('ERROR');
    });

    it('logs WARNING and proceeds when FULL_EXPORT_AUDIT_FAIL_OPEN is true', async () => {
        process.env.FULL_EXPORT_AUDIT_FAIL_OPEN = 'true';
        const {
            registerExportAuditSink,
            startFullDataExportAudit
        } = await loadAudit();
        registerExportAuditSink({
            name: 'broken-sink',
            async recordStart() {
                throw new Error('sink unavailable');
            },
            async recordFinish() {}
        });

        const lines = [];
        await startFullDataExportAudit(baseEvent(), { log: (line) => lines.push(line) });
        const parsed = lines.map((line) => JSON.parse(line));
        expect(parsed.some((entry) => entry.severity === 'WARNING')).to.equal(true);
    });

    it('logs a recordFinish error and does not throw', async () => {
        const {
            registerExportAuditSink,
            finishFullDataExportAudit
        } = await loadAudit();
        registerExportAuditSink({
            name: 'broken-finish',
            async recordStart() {},
            async recordFinish() {
                throw new Error('finish failed');
            }
        });

        const lines = [];
        await finishFullDataExportAudit({
            event: 'full_data_export_completed',
            ...baseEvent(),
            counts: { veterans: 0 },
            bytesSent: 0,
            durationMs: 1
        }, { log: (line) => lines.push(line) });

        const parsed = lines.map((line) => JSON.parse(line));
        expect(parsed.some((entry) => entry.severity === 'ERROR')).to.equal(true);
    });
});
