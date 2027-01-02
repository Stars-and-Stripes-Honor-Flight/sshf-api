import { redactSsn } from './ssn_guard.js';

/**
 * Emit a single-line structured Cloud Logging JSON entry for an AI call.
 * Only allowlisted, non-secret, SSN-scrubbed fields are included.
 * @param {object} [payload]
 * @param {{ log?: (line: string) => void }} [options]
 * @returns {object}
 */
export function logAiAuditEvent(payload = {}, options = {}) {
    const log = options.log ?? console.log;
    const entry = {
        severity: 'INFO',
        timestamp: new Date().toISOString(),
        event: typeof payload.event === 'string' ? payload.event : 'ai_event',
        userEmail: typeof payload.userEmail === 'string' ? payload.userEmail : '',
        question: redactSsn(typeof payload.question === 'string' ? payload.question : ''),
        structured: payload.structured ?? null,
        droppedCount: Number.isFinite(payload.droppedCount) ? payload.droppedCount : 0,
        outcome: typeof payload.outcome === 'string' ? payload.outcome : 'unknown',
        model: typeof payload.model === 'string' ? payload.model : '',
        promptTokens: Number.isFinite(payload.promptTokens) ? payload.promptTokens : 0,
        outputTokens: Number.isFinite(payload.outputTokens) ? payload.outputTokens : 0,
        thoughtsTokens: Number.isFinite(payload.thoughtsTokens) ? payload.thoughtsTokens : 0,
        estimatedCostUsd: Number.isFinite(payload.estimatedCostUsd) ? payload.estimatedCostUsd : 0,
        latencyMs: Number.isFinite(payload.latencyMs) ? payload.latencyMs : 0
    };

    if (entry.event === 'ai_help_ask') {
        entry.cachedTokens = Number.isFinite(payload.cachedTokens) ? payload.cachedTokens : 0;
        if (typeof payload.currentRoute === 'string' && payload.currentRoute.length > 0) {
            entry.currentRoute = payload.currentRoute;
        }
        entry.sourceCount = Number.isFinite(payload.sourceCount) ? payload.sourceCount : 0;
        entry.linkCount = Number.isFinite(payload.linkCount) ? payload.linkCount : 0;
    }

    log(JSON.stringify(entry));
    return entry;
}
