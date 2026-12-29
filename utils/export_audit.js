import { redactSsn } from './ssn_guard.js';

const registeredSinks = [];

/**
 * @returns {boolean}
 */
function isFailOpen() {
    return process.env.FULL_EXPORT_AUDIT_FAIL_OPEN === 'true';
}

/**
 * Emit a single-line structured Cloud Logging JSON entry for a full data export.
 * @param {object} [payload]
 * @param {{ log?: (line: string) => void }} [options]
 * @returns {object}
 */
export function logExportAuditEvent(payload = {}, options = {}) {
    const log = options.log ?? console.log;
    const entry = {
        severity: typeof payload.severity === 'string' ? payload.severity : 'NOTICE',
        timestamp: new Date().toISOString(),
        event: typeof payload.event === 'string' ? payload.event : 'full_data_export_event',
        exportId: typeof payload.exportId === 'string' ? payload.exportId : '',
        actor: payload.actor && typeof payload.actor === 'object' ? {
            email: typeof payload.actor.email === 'string' ? payload.actor.email : '',
            name: typeof payload.actor.name === 'string' ? payload.actor.name : ''
        } : { email: '', name: '' },
        reason: redactSsn(typeof payload.reason === 'string' ? payload.reason : ''),
        database: typeof payload.database === 'string' ? payload.database : ''
    };

    if (payload.counts && typeof payload.counts === 'object') {
        entry.counts = payload.counts;
    }
    if (Number.isFinite(payload.bytesSent)) {
        entry.bytesSent = payload.bytesSent;
    }
    if (Number.isFinite(payload.durationMs)) {
        entry.durationMs = payload.durationMs;
    }
    if (typeof payload.error === 'string' && payload.error.length > 0) {
        entry.error = payload.error;
    }

    log(JSON.stringify(entry));
    return entry;
}

/**
 * @param {{ name?: string, recordStart?: (event: object) => Promise<void> | void, recordFinish?: (event: object) => Promise<void> | void }} sink
 */
export function registerExportAuditSink(sink) {
    registeredSinks.push(sink);
}

export function clearExportAuditSinks() {
    registeredSinks.length = 0;
}

function resolveSinks(options = {}) {
    const extra = Array.isArray(options.sinks) ? options.sinks : [];
    return [...registeredSinks, ...extra];
}

/**
 * @param {object} event
 * @param {{ log?: (line: string) => void, sinks?: object[] }} [options]
 */
export async function startFullDataExportAudit(event, options = {}) {
    const sinks = resolveSinks(options);
    const base = {
        exportId: event.exportId,
        actor: event.actor,
        reason: event.reason,
        database: event.database
    };

    for (const sink of sinks) {
        try {
            if (typeof sink.recordStart === 'function') {
                await sink.recordStart(base);
            }
        } catch (error) {
            if (!isFailOpen()) {
                logExportAuditEvent({
                    severity: 'ERROR',
                    event: 'full_data_export_audit_sink_error',
                    error: error instanceof Error ? error.message : String(error),
                    ...base
                }, options);
                throw error;
            }
            logExportAuditEvent({
                severity: 'WARNING',
                event: 'full_data_export_audit_sink_error',
                error: error instanceof Error ? error.message : String(error),
                ...base
            }, options);
        }
    }

    logExportAuditEvent({
        event: 'full_data_export_started',
        ...base
    }, options);
}

/**
 * @param {object} event
 * @param {{ log?: (line: string) => void, sinks?: object[] }} [options]
 */
export async function finishFullDataExportAudit(event, options = {}) {
    const sinks = resolveSinks(options);
    const base = {
        exportId: event.exportId,
        actor: event.actor,
        reason: event.reason,
        database: event.database
    };
    const payload = {
        event: typeof event.event === 'string' ? event.event : 'full_data_export_completed',
        counts: event.counts,
        bytesSent: event.bytesSent,
        durationMs: event.durationMs,
        error: event.error,
        ...base
    };

    for (const sink of sinks) {
        try {
            if (typeof sink.recordFinish === 'function') {
                await sink.recordFinish(payload);
            }
        } catch (error) {
            logExportAuditEvent({
                severity: 'ERROR',
                event: 'full_data_export_audit_sink_error',
                error: error instanceof Error ? error.message : String(error),
                ...base
            }, options);
        }
    }

    logExportAuditEvent(payload, options);
}