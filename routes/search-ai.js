import { buildSearchCatalog } from '../models/search_catalog.js';
import { SearchInterpretRequest } from '../models/search_interpret_request.js';
import { buildSearchInterpretResult } from '../models/search_interpret_result.js';
import { logAiAuditEvent } from '../utils/ai_audit.js';
import { createAiBudget, estimateCostUsd } from '../utils/ai_budget.js';
import { interpretSearchQuestion, VertexAiError } from '../utils/vertex_ai.js';

const defaultBudget = createAiBudget();

/**
 * Return true when AI search interpretation is enabled via env flag.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isAiInterpretEnabled(env = process.env) {
    return env?.AI_SEARCH_INTERPRET_ENABLED === 'true';
}

/**
 * Build a POST /search/interpret route handler with optional dependency injection for tests.
 * @param {object} [deps]
 */
export function createPostSearchInterpret(deps = {}) {
    const interpretQuestion = deps.interpretQuestion ?? interpretSearchQuestion;
    const budget = deps.budget ?? defaultBudget;
    const auditLog = deps.auditLog ?? logAiAuditEvent;
    const now = deps.now ?? (() => Date.now());
    const getEnv = () => deps.env ?? process.env;

    return async function postSearchInterpret(req, res) {
        if (!isAiInterpretEnabled(getEnv())) {
            return res.status(404).json({ error: 'AI search interpretation is not enabled' });
        }

        let parsedRequest;
        try {
            parsedRequest = new SearchInterpretRequest(req.body);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }

        const startedAt = now();
        const userEmail = req.user?.email || '';

        const budgetCheck = budget.canSpend();
        if (!budgetCheck.allowed) {
            auditLog({
                event: 'ai_search_interpret',
                userEmail,
                question: parsedRequest.question,
                outcome: 'budget_exceeded',
                latencyMs: Math.max(0, now() - startedAt)
            });
            return res.status(429).json({
                error: budgetCheck.reason || 'Daily AI budget cap reached'
            });
        }

        let usage = {};
        let model = '';
        let estimatedCostUsd = 0;

        try {
            const catalog = buildSearchCatalog();
            const vertexResult = await interpretQuestion({
                question: parsedRequest.question,
                flights: parsedRequest.flights,
                catalog
            });
            usage = vertexResult?.usage || {};
            model = vertexResult?.model || '';
            const recorded = budget.record(usage);
            estimatedCostUsd = recorded?.estimatedCostUsd ?? estimateCostUsd(usage);

            const result = buildSearchInterpretResult(vertexResult?.parsed, { catalog });
            auditLog({
                event: 'ai_search_interpret',
                userEmail,
                question: parsedRequest.question,
                structured: result.structured,
                droppedCount: result.dropped.length,
                outcome: 'success',
                model,
                promptTokens: usage.promptTokens || 0,
                outputTokens: usage.outputTokens || 0,
                thoughtsTokens: usage.thoughtsTokens || 0,
                estimatedCostUsd,
                latencyMs: Math.max(0, now() - startedAt)
            });
            return res.json(result);
        } catch (error) {
            const latencyMs = Math.max(0, now() - startedAt);
            const commonAudit = {
                event: 'ai_search_interpret',
                userEmail,
                question: parsedRequest.question,
                model,
                promptTokens: usage.promptTokens || 0,
                outputTokens: usage.outputTokens || 0,
                thoughtsTokens: usage.thoughtsTokens || 0,
                estimatedCostUsd,
                latencyMs
            };

            if (error?.code === 'EMPTY_INTERPRETATION') {
                const dropped = Array.isArray(error.dropped) ? error.dropped : [];
                auditLog({
                    ...commonAudit,
                    droppedCount: dropped.length,
                    outcome: 'empty_interpretation'
                });
                return res.status(422).json({ error: error.message, dropped });
            }

            if (error instanceof VertexAiError) {
                console.error('Vertex AI error:', error.code, error.status ?? '');
            }

            if (
                error?.code === 'INVALID_MODEL_OUTPUT'
                || (error instanceof VertexAiError && error.code === 'INVALID_RESPONSE')
            ) {
                auditLog({ ...commonAudit, outcome: 'invalid_response' });
                return res.status(502).json({ error: 'AI service returned an invalid response' });
            }

            if (
                error instanceof VertexAiError
                && (error.code === 'UNAVAILABLE' || error.code === 'TIMEOUT' || error.code === 'CONFIG_ERROR')
            ) {
                auditLog({ ...commonAudit, outcome: error.code.toLowerCase() });
                return res.status(503).json({
                    error: 'AI search interpretation is currently unavailable'
                });
            }

            auditLog({ ...commonAudit, outcome: 'error' });
            return res.status(500).json({ error: 'Failed to interpret search question' });
        }
    };
}

/**
 * @swagger
 * /search/interpret:
 *   post:
 *     summary: Interpret a plain-language search question into a structured search query
 *     description: |
 *       Uses Gemini on Vertex AI (when AI_SEARCH_INTERPRET_ENABLED=true) to translate
 *       a plain-language question into validated filters compatible with POST /search/structured.
 *       Only field catalog metadata, optional flight names/dates, and the sanitized question
 *       are sent to the model; no veteran or guardian record data is sent or queried.
 *     tags: [Search]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/SearchInterpretRequest'
 *           example:
 *             question: veterans from Springfield on F23 who still need a jacket
 *             flights:
 *               - name: F23
 *                 flight_date: '2026-11-04'
 *     responses:
 *       200:
 *         description: Validated structured search filters and explanation
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SearchInterpretResult'
 *             example:
 *               structured:
 *                 types:
 *                   - Veteran
 *                 text: ''
 *                 conditions:
 *                   - field: address.city
 *                     op: equals
 *                     value: Springfield
 *                   - field: flight.id
 *                     op: equals
 *                     value: F23
 *                   - field: apparel.jacket_size
 *                     op: is_empty
 *               explanation: Veterans from Springfield on F23 whose jacket size is empty.
 *               dropped: []
 *               catalogVersion: example-catalog-version-sha256
 *       400:
 *         description: Validation failed (invalid payload or SSN detected)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - insufficient permissions
 *       404:
 *         description: AI search interpretation is not enabled
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       422:
 *         description: Question could not be mapped to any supported search filter
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [error, dropped]
 *               properties:
 *                 error:
 *                   type: string
 *                 dropped:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       clause:
 *                         type: string
 *                       reason:
 *                         type: string
 *       429:
 *         description: Per-user AI rate limit or daily AI budget cap exceeded
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       502:
 *         description: Vertex AI returned invalid or non-schema output
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Vertex AI unavailable, timed out, or unconfigured
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
export const postSearchInterpret = createPostSearchInterpret();
