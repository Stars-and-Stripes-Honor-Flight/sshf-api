import fs from 'node:fs';
import path from 'node:path';
import { HelpAskRequest } from '../models/help_ask_request.js';
import { HELP_RESPONSE_SCHEMA, buildHelpAskResult } from '../models/help_ask_result.js';
import { buildHelpSystemInstruction, DEFAULT_HELP_DOCS_DIR, loadHelpDocs } from '../models/help_docs.js';
import { logAiAuditEvent } from '../utils/ai_audit.js';
import { estimateCostUsd, getSharedAiBudget } from '../utils/ai_budget.js';
import { generateVertexJson, VertexAiError } from '../utils/vertex_ai.js';

const HELP_UNAVAILABLE = { error: 'Help docs are unavailable' };
const HELP_NOT_ENABLED = { error: 'AI help is not enabled' };
export const DEFAULT_HELP_TIMEOUT_MS = 30000;
export const DEFAULT_HELP_MAX_OUTPUT_TOKENS = 2048;

let defaultHelpDocs = null;

try {
    defaultHelpDocs = loadHelpDocs({ docsDir: DEFAULT_HELP_DOCS_DIR });
} catch {
    defaultHelpDocs = null;
}

export function setDefaultHelpDocs(docs) {
    defaultHelpDocs = docs;
}

export function getDefaultHelpDocs() {
    return defaultHelpDocs;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function isAiHelpEnabled(env = process.env) {
    return env?.AI_HELP_ENABLED === 'true';
}

function resolveDocs(deps) {
    if (Object.prototype.hasOwnProperty.call(deps, 'docs')) {
        return deps.docs;
    }
    return defaultHelpDocs;
}

function helpUnavailable(res) {
    return res.status(503).json(HELP_UNAVAILABLE);
}

function buildUserText(request) {
    const parts = [];
    for (const turn of request.history) {
        parts.push(`User: ${turn.question}`);
        parts.push(`Assistant: ${turn.answer}`);
    }
    parts.push(`User: ${request.question}`);
    return parts.join('\n');
}

function parseHelpTimeout(env) {
    const raw = env?.VERTEX_TIMEOUT_MS;
    if (raw === undefined || raw === null) {
        return DEFAULT_HELP_TIMEOUT_MS;
    }
    const trimmed = String(raw).trim();
    if (!/^\d+$/.test(trimmed)) {
        return DEFAULT_HELP_TIMEOUT_MS;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_HELP_TIMEOUT_MS;
}

async function askVertex(deps, request, user) {
    const docs = resolveDocs(deps);
    const roles = Array.isArray(user?.authorizationRoles) ? user.authorizationRoles : [];
    const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
    const generateJson = deps.generateJson ?? generateVertexJson;
  return generateJson({
        systemInstruction: buildHelpSystemInstruction(docs, {
            roles,
            permissions,
            currentRoute: request.currentRoute
        }),
        userText: buildUserText(request),
        responseSchema: HELP_RESPONSE_SCHEMA,
        maxOutputTokens: deps.maxOutputTokens ?? DEFAULT_HELP_MAX_OUTPUT_TOKENS,
        timeoutMs: deps.timeoutMs ?? parseHelpTimeout(deps.env ?? process.env),
        env: deps.env
    });
}

export function createPostHelpAsk(deps = {}) {
    const auditLog = deps.auditLog ?? logAiAuditEvent;
    const now = deps.now ?? (() => Date.now());
    const getEnv = () => deps.env ?? process.env;

    return async function postHelpAsk(req, res) {
        const budget = deps.budget ?? getSharedAiBudget();
        const docs = resolveDocs(deps);
        if (!docs) {
            return helpUnavailable(res);
        }
        if (!isAiHelpEnabled(getEnv())) {
            return res.status(404).json(HELP_NOT_ENABLED);
        }

        let parsedRequest;
        try {
            parsedRequest = new HelpAskRequest(req.body);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }

        const startedAt = now();
        const userEmail = req.user?.email || '';
        const permissions = Array.isArray(req.user?.permissions) ? req.user.permissions : [];

        const budgetCheck = budget.canSpend();
        if (!budgetCheck.allowed) {
            auditLog({
                event: 'ai_help_ask',
                userEmail,
                question: parsedRequest.question,
                outcome: 'budget_exceeded',
                latencyMs: Math.max(0, now() - startedAt),
                currentRoute: parsedRequest.currentRoute
            });
            return res.status(429).json({
                error: budgetCheck.reason || 'Daily AI budget cap reached'
            });
        }

        let usage = {};
        let model = '';
        let estimatedCostUsd = 0;

        try {
            const vertexResult = await askVertex(deps, parsedRequest, req.user);
            usage = vertexResult?.usage || {};
            model = vertexResult?.model || '';
            const recorded = budget.record(usage);
            estimatedCostUsd = recorded?.estimatedCostUsd ?? estimateCostUsd(usage);

            const parsed = vertexResult?.parsed ?? {};
            const result = buildHelpAskResult(parsed, docs, permissions);
            if (!result.answer) {
                throw new VertexAiError('Missing answer', 'INVALID_RESPONSE');
            }

            const outcome = result.answered ? 'success' : 'not_answered';
            auditLog({
                event: 'ai_help_ask',
                userEmail,
                question: parsedRequest.question,
                outcome,
                model,
                promptTokens: usage.promptTokens || 0,
                outputTokens: usage.outputTokens || 0,
                thoughtsTokens: usage.thoughtsTokens || 0,
                cachedTokens: usage.cachedTokens || 0,
                estimatedCostUsd,
                latencyMs: Math.max(0, now() - startedAt),
                currentRoute: parsedRequest.currentRoute,
                sourceCount: result.sources.length,
                linkCount: result.links.length
            });

            return res.status(200).json(result);
        } catch (error) {
            const latencyMs = Math.max(0, now() - startedAt);
            const commonAudit = {
                event: 'ai_help_ask',
                userEmail,
                question: parsedRequest.question,
                model,
                promptTokens: usage.promptTokens || 0,
                outputTokens: usage.outputTokens || 0,
                thoughtsTokens: usage.thoughtsTokens || 0,
                cachedTokens: usage.cachedTokens || 0,
                estimatedCostUsd,
                latencyMs,
                currentRoute: parsedRequest.currentRoute
            };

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
                return res.status(503).json({ error: 'AI help is currently unavailable' });
            }

            auditLog({ ...commonAudit, outcome: 'error' });
            return res.status(500).json({ error: 'Failed to process help question' });
        }
    };
}

export function createGetHelpDocs(deps = {}) {
    return function getHelpDocs(req, res) {
        const docs = resolveDocs(deps);
        if (!docs) {
            return helpUnavailable(res);
        }
        return res.json({
            version: docs.version,
            topics: docs.topics.map((topic) => ({
                slug: topic.slug,
                title: topic.title,
                order: topic.order,
                sections: topic.sections.map((section) => ({
                    anchor: section.anchor,
                    title: section.title
                }))
            }))
        });
    };
}

export function createGetHelpDoc(deps = {}) {
    return function getHelpDoc(req, res) {
        const docs = resolveDocs(deps);
        if (!docs) {
            return helpUnavailable(res);
        }
        const slug = typeof req.params?.slug === 'string' ? req.params.slug : '';
        const topic = docs.topics.find((item) => item.slug === slug);
        if (!topic) {
            return res.status(404).json({ error: 'Help topic not found' });
        }
        return res.json({
            slug: topic.slug,
            title: topic.title,
            markdown: topic.markdown,
            sections: topic.sections,
            routes: topic.routes
        });
    };
}

export function createGetHelpAsset(deps = {}) {
    return function getHelpAsset(req, res) {
        const docs = resolveDocs(deps);
        if (!docs) {
            return helpUnavailable(res);
        }
        const file = typeof req.params?.file === 'string' ? req.params.file : '';
        if (!/^[a-z0-9-]+\.png$/.test(file) || !docs.assets.has(file)) {
            return res.status(404).json({ error: 'Help asset not found' });
        }
        const assetPath = path.join(docs.docsDir, 'img', file);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.type('png');
        const stream = fs.createReadStream(assetPath);
        stream.on('error', () => {
            if (!res.headersSent) {
                res.status(404).json({ error: 'Help asset not found' });
            } else {
                res.destroy();
            }
        });
        res.on('close', () => {
            stream.destroy();
        });
        stream.pipe(res);
    };
}

export const postHelpAsk = createPostHelpAsk();
export const getHelpDocs = createGetHelpDocs();
export const getHelpDoc = createGetHelpDoc();
export const getHelpAsset = createGetHelpAsset();

/**
 * @swagger
 * /help/ask:
 *   post:
 *     summary: Ask the in-app help assistant a how-to question
 *     description: |
 *       Grounded in docs/help and live permission facts. Requires AI_HELP_ENABLED=true.
 *       Auth-only with requireAccess; no CouchDB access.
 *     tags: [Help]
 *     security:
 *       - GoogleAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/HelpAskRequest'
 *           example:
 *             question: How do I check in guardians for training?
 *             currentRoute: /flights/details
 *     responses:
 *       200:
 *         description: Help answer with sources and app links
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/HelpAskResult'
 *       400:
 *         description: Validation failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Signed-in account without app access
 *       404:
 *         description: AI help is not enabled
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         description: AI rate or budget limit
 *       502:
 *         description: Invalid model output
 *       503:
 *         description: Help or Vertex unavailable
 *       500:
 *         description: Unexpected error
 */

/**
 * @swagger
 * /help/docs:
 *   get:
 *     summary: List help topics
 *     tags: [Help]
 *     security:
 *       - GoogleAuth: []
 *     responses:
 *       200:
 *         description: Topic index
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/HelpDocList'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Signed-in account without app access
 *       503:
 *         description: Help docs unavailable
 */

/**
 * @swagger
 * /help/docs/{slug}:
 *   get:
 *     summary: Fetch one help topic as Markdown
 *     tags: [Help]
 *     security:
 *       - GoogleAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Topic body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/HelpDoc'
 *       404:
 *         description: Unknown topic
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Signed-in account without app access
 *       503:
 *         description: Help docs unavailable
 */

/**
 * @swagger
 * /help/assets/{file}:
 *   get:
 *     summary: Stream a help topic PNG asset
 *     tags: [Help]
 *     security:
 *       - GoogleAuth: []
 *     parameters:
 *       - in: path
 *         name: file
 *         required: true
 *         schema:
 *           type: string
 *           pattern: '^[a-z0-9-]+\\.png$'
 *     responses:
 *       200:
 *         description: PNG bytes
 *         headers:
 *           Cache-Control:
 *             schema:
 *               type: string
 *               example: private, max-age=3600
 *       404:
 *         description: Asset not found
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Signed-in account without app access
 *       503:
 *         description: Help docs unavailable
 */