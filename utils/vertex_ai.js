import { GoogleAuth } from 'google-auth-library';
import { buildSearchCatalog } from '../models/search_catalog.js';

export const DEFAULT_VERTEX_LOCATION = 'global';
export const DEFAULT_VERTEX_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_VERTEX_TIMEOUT_MS = 15000;

const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

const NONE_EMPTY_FIELDS_LIST = [
    'flight.bus',
    'flight.id',
    'flight.training',
    'apparel.jacket_size',
    'apparel.shirt_size',
    'apparel.delivery',
    'apparel.item',
    'shirt.size',
    'medical.food_restriction',
    'accommodations.room_type'
];

export const INTERPRET_RESPONSE_SCHEMA = Object.freeze({
    type: 'OBJECT',
    required: ['types', 'text', 'conditions', 'explanation', 'unsupported'],
    properties: {
        types: {
            type: 'ARRAY',
            items: { type: 'STRING' }
        },
        text: { type: 'STRING' },
        conditions: {
            type: 'ARRAY',
            items: {
                type: 'OBJECT',
                required: ['field', 'op'],
                properties: {
                    field: { type: 'STRING' },
                    op: { type: 'STRING' },
                    stringValue: { type: 'STRING', nullable: true },
                    numberValue: { type: 'NUMBER', nullable: true },
                    booleanValue: { type: 'BOOLEAN', nullable: true },
                    stringValues: {
                        type: 'ARRAY',
                        nullable: true,
                        items: { type: 'STRING' }
                    },
                    rangeStart: { type: 'STRING', nullable: true },
                    rangeEnd: { type: 'STRING', nullable: true }
                }
            }
        },
        explanation: { type: 'STRING' },
        unsupported: {
            type: 'ARRAY',
            items: {
                type: 'OBJECT',
                required: ['clause', 'reason'],
                properties: {
                    clause: { type: 'STRING' },
                    reason: { type: 'STRING' }
                }
            }
        }
    }
});

/** Error thrown when a Vertex AI configuration, upstream, timeout, or response issue occurs. */
export class VertexAiError extends Error {
    constructor(message, code, options = {}) {
        super(message);
        this.name = 'VertexAiError';
        this.code = code;
        if (options.status !== undefined) {
            this.status = options.status;
        }
        if (options.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}

function parseTimeoutMs(raw, fallback) {
    if (raw === undefined || raw === null) {
        return fallback;
    }
    const trimmed = String(raw).trim();
    if (!/^\d+$/.test(trimmed)) {
        return fallback;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function formatRecordTypes(recordTypes) {
    const hasVet = recordTypes.includes('Veteran');
    const hasGrd = recordTypes.includes('Guardian');
    if (hasVet && hasGrd) {
        return 'V/G';
    }
    return hasVet ? 'V' : 'G';
}

function formatFieldOptions(field) {
    if (field.optionsByRecordType) {
        const vetVals = (field.optionsByRecordType.Veteran || []).map((opt) => opt.value).join(',');
        const grdVals = (field.optionsByRecordType.Guardian || []).map((opt) => opt.value).join(',');
        return `opts=V:[${vetVals}];G:[${grdVals}]`;
    }
    if (Array.isArray(field.options) && field.options.length > 0) {
        const vals = field.options.map((opt) => (
            field.field === 'flight.bus' && opt.value !== 'None'
                ? `${opt.value}(${opt.label})`
                : opt.value
        )).join(',');
        return `opts=[${vals}]`;
    }
    return '';
}

/**
 * Serialize the search catalog into a compact deterministic prompt table (< 10 KB).
 * @param {object} [catalog]
 * @returns {string}
 */
export function buildCompactCatalogPrompt(catalog = buildSearchCatalog()) {
    const opLines = Object.entries(catalog.operatorsByType || {})
        .map(([type, ops]) => `${type}: ${ops.join(',')}`)
        .join('; ');

    const fieldLines = (catalog.fields || []).map((field) => {
        const parts = [field.field, field.type, formatRecordTypes(field.recordTypes || [])];
        if (field.long) {
            parts.push('long(ops:equals,contains,is_empty,is_not_empty)');
        }
        if (field.caseSensitive) {
            parts.push('cs');
        }
        const opts = formatFieldOptions(field);
        if (opts) {
            parts.push(opts);
        }
        return parts.join('|');
    });

    return [
        `operatorsByType: ${opLines}`,
        `NONE_EMPTY_FIELDS (treat 'None' as empty for is_empty/is_not_empty): ${NONE_EMPTY_FIELDS_LIST.join(',')}`,
        'Fields (path|type|V=Veteran,G=Guardian):',
        ...fieldLines
    ].join('\n');
}

/**
 * Build the system instruction for plain-language to structured search translation.
 * @param {{ catalog?: object, flights?: Array<{ name: string, flight_date?: string }> }} [options]
 * @returns {string}
 */
export function buildInterpretSystemInstruction(options = {}) {
    const catalog = options.catalog ?? buildSearchCatalog();
    const flights = Array.isArray(options.flights) ? options.flights : [];

    const lines = [
        'You convert plain-language Honor Flight search questions into structured search filters.',
        'Return ONLY valid JSON matching the response schema. Never invent field names, operators, or enum values outside the catalog below.',
        'Never emit Mongo/Mango $ operators ($regex, $where, $set, etc.).',
        'Domain rules:',
        '- Bus colors: 1=Red, 2=White, 3=Blue, 4=Green, 5=Gold (e.g. "Alpha Green" -> flight.bus value "Alpha4", "Bravo White" -> "Bravo2"). Use canonical codes (Alpha4) in conditions and color names (Alpha Green) in explanation.',
        '- "Medical Team" refers to Guardian records with crew.crew_position is "Medical Team" (and types ["Guardian"]).',
        '- Requests like "need a jacket" or "missing shirt size" map to is_empty on apparel.jacket_size / apparel.shirt_size (NONE_EMPTY_FIELDS already match "None", "", null, missing).',
        '- Use stringValue for scalar text/date/single enum, stringValues for multi-value enum (is / is_not), numberValue for scalar number, booleanValue for boolean, and rangeStart/rangeEnd for between.',
        '- Leave value slots null/omitted for is_empty and is_not_empty.',
        '- Put any requested constraint that does not map cleanly to a catalog field or provided flight in unsupported with a short helpful reason.',
        '- Keep explanation under 300 characters, plain language, using bus color names rather than raw bus codes.'
    ];

    if (flights.length > 0) {
        const flightList = flights
            .map((f) => (f.flight_date ? `${f.name} (${f.flight_date})` : f.name))
            .join(', ');
        lines.push(`Available flights (map matching flight references to flight.id equals <name>): ${flightList}`);
    } else {
        lines.push('No flight list was provided; if the user names a relative flight like "November flight" rather than an exact flight code, put it in unsupported and tell them to select a flight code.');
    }

    lines.push('');
    lines.push(buildCompactCatalogPrompt(catalog));
    return lines.join('\n');
}

async function resolveProjectId(options, env, auth) {
    if ('projectId' in options) {
        return typeof options.projectId === 'string' ? options.projectId.trim() : '';
    }
    const fromEnv = env.VERTEX_PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT;
    if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
        return fromEnv.trim();
    }
    try {
        const discovered = await auth.getProjectId();
        return typeof discovered === 'string' ? discovered.trim() : '';
    } catch {
        return '';
    }
}

async function resolveAccessToken(options, auth) {
    if (typeof options.getAccessToken === 'function') {
        return options.getAccessToken();
    }
    try {
        const token = await auth.getAccessToken();
        if (!token) {
            throw new Error('Empty access token');
        }
        return token;
    } catch (error) {
        throw new VertexAiError('Vertex AI credentials are unavailable', 'UNAVAILABLE', {
            cause: error
        });
    }
}

function extractUsage(payload) {
    const meta = payload?.usageMetadata || {};
    const promptTokens = Number.isFinite(meta.promptTokenCount) ? meta.promptTokenCount : 0;
    const outputTokens = Number.isFinite(meta.candidatesTokenCount) ? meta.candidatesTokenCount : 0;
    const thoughtsTokens = Number.isFinite(meta.thoughtsTokenCount) ? meta.thoughtsTokenCount : 0;
    const cachedTokens = Number.isFinite(meta.cachedContentTokenCount) ? meta.cachedContentTokenCount : 0;
    const totalTokens = Number.isFinite(meta.totalTokenCount)
        ? meta.totalTokenCount
        : promptTokens + outputTokens + thoughtsTokens;
    return { promptTokens, outputTokens, thoughtsTokens, totalTokens, cachedTokens };
}

function buildThinkingConfig(model, options = {}) {
    if (/gemini-3/i.test(model)) {
        return { thinkingLevel: 'MINIMAL' };
    }
    return { thinkingBudget: options.thinkingBudget ?? 0 };
}

/**
 * Call regional Vertex AI Gemini generateContent and parse JSON output.
 * @param {object} options
 * @returns {Promise<{ parsed: object, usage: object, model: string, location: string }>}
 */
export async function generateVertexJson(options = {}) {
    const env = options.env ?? process.env;
    const location = String(options.location || env.VERTEX_LOCATION || DEFAULT_VERTEX_LOCATION).trim();
    const model = String(options.model || env.VERTEX_MODEL || DEFAULT_VERTEX_MODEL).trim();
    const timeoutMs = options.timeoutMs ?? parseTimeoutMs(env.VERTEX_TIMEOUT_MS, DEFAULT_VERTEX_TIMEOUT_MS);
    const fetchImpl = options.fetch ?? global.fetch;

    const auth = options.auth ?? new GoogleAuth({ scopes: [CLOUD_PLATFORM_SCOPE] });
    const projectId = await resolveProjectId(options, env, auth);
    if (!projectId) {
        throw new VertexAiError('Vertex AI project ID is not configured', 'CONFIG_ERROR');
    }

    const token = await resolveAccessToken(options, auth);
    if (!token) {
        throw new VertexAiError('Vertex AI access token is unavailable', 'UNAVAILABLE');
    }

    const host = location === 'global'
        ? 'aiplatform.googleapis.com'
        : `${encodeURIComponent(location)}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;

    const generationConfig = {
        responseMimeType: 'application/json',
        temperature: options.temperature ?? 0.1,
        maxOutputTokens: options.maxOutputTokens ?? 1024,
        thinkingConfig: buildThinkingConfig(model, options)
    };
    if (options.responseSchema) {
        generationConfig.responseSchema = options.responseSchema;
    }

    const body = {
        systemInstruction: {
            parts: [{ text: String(options.systemInstruction || '') }]
        },
        contents: [
            {
                role: 'user',
                parts: [{ text: String(options.userText || '') }]
            }
        ],
        generationConfig
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
        response = await fetchImpl(url, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body),
            signal: controller.signal
        });
    } catch (error) {
        if (error?.name === 'AbortError') {
            throw new VertexAiError(`Vertex AI request timed out after ${timeoutMs}ms`, 'TIMEOUT', {
                cause: error
            });
        }
        throw new VertexAiError('Vertex AI request failed', 'UNAVAILABLE', { cause: error });
    } finally {
        clearTimeout(timer);
    }

    if (!response?.ok) {
        throw new VertexAiError(
            `Vertex AI upstream error (${response?.status ?? 'unknown'})`,
            'UNAVAILABLE',
            { status: response?.status }
        );
    }

    let payload;
    try {
        payload = await response.json();
    } catch (error) {
        throw new VertexAiError('Vertex AI returned invalid JSON envelope', 'INVALID_RESPONSE', {
            cause: error
        });
    }

    const rawText = payload?.candidates?.[0]?.content?.parts
        ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim();

    if (!rawText) {
        throw new VertexAiError('Vertex AI returned no content', 'INVALID_RESPONSE');
    }

    let parsed;
    try {
        parsed = JSON.parse(rawText);
    } catch (error) {
        throw new VertexAiError('Vertex AI returned non-JSON model output', 'INVALID_RESPONSE', {
            cause: error
        });
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new VertexAiError('Vertex AI returned non-object JSON output', 'INVALID_RESPONSE');
    }

    return {
        parsed,
        usage: extractUsage(payload),
        model,
        location
    };
}

/**
 * Translate a plain-language search question using Vertex AI Gemini.
 * @param {{ question: string, flights?: Array<object>, catalog?: object }} options
 */
export async function interpretSearchQuestion(options = {}) {
    const {
        question,
        flights = [],
        catalog = buildSearchCatalog(),
        ...rest
    } = options;
    const systemInstruction = buildInterpretSystemInstruction({ catalog, flights });
    return generateVertexJson({
        ...rest,
        systemInstruction,
        userText: question,
        responseSchema: INTERPRET_RESPONSE_SCHEMA
    });
}
