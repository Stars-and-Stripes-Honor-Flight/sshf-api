const DEFAULT_MAX_TOKENS = 20000000;
const DEFAULT_MAX_COST_USD = 5;

// Gemini 2.5 Flash standard Vertex pricing (USD per 1M tokens)
const DEFAULT_PRICING = Object.freeze({
    inputPerMillion: 0.30,
    outputPerMillion: 2.50
});

function parsePositiveInt(raw, envVar, defaultValue) {
    if (raw === undefined || raw === null) {
        return defaultValue;
    }
    const trimmed = String(raw).trim();
    if (!/^\d+$/.test(trimmed)) {
        console.warn(`Invalid ${envVar} value ${String(raw)}; using default ${defaultValue}.`);
        return defaultValue;
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        console.warn(`Invalid ${envVar} value ${String(raw)}; using default ${defaultValue}.`);
        return defaultValue;
    }
    return parsed;
}

function parsePositiveFloat(raw, envVar, defaultValue) {
    if (raw === undefined || raw === null) {
        return defaultValue;
    }
    const trimmed = String(raw).trim();
    if (trimmed === '' || !/^\d+(?:\.\d+)?$/.test(trimmed)) {
        console.warn(`Invalid ${envVar} value ${String(raw)}; using default ${defaultValue}.`);
        return defaultValue;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        console.warn(`Invalid ${envVar} value ${String(raw)}; using default ${defaultValue}.`);
        return defaultValue;
    }
    return parsed;
}

function nonNegativeTokenCount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Read daily AI token and cost limits from environment variables.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ maxTokens: number, maxCostUsd: number }}
 */
export function readAiBudgetConfig(env = process.env) {
    return {
        maxTokens: parsePositiveInt(
            env.AI_DAILY_MAX_TOKENS,
            'AI_DAILY_MAX_TOKENS',
            DEFAULT_MAX_TOKENS
        ),
        maxCostUsd: parsePositiveFloat(
            env.AI_DAILY_MAX_COST_USD,
            'AI_DAILY_MAX_COST_USD',
            DEFAULT_MAX_COST_USD
        )
    };
}

/**
 * Estimate USD spend from Vertex AI token usage metadata.
 * @param {{ promptTokens?: number, outputTokens?: number, thoughtsTokens?: number }} [usage]
 * @param {{ inputPerMillion?: number, outputPerMillion?: number }} [pricing]
 * @returns {number}
 */
export function estimateCostUsd(usage = {}, pricing = DEFAULT_PRICING) {
    const promptTokens = nonNegativeTokenCount(usage?.promptTokens);
    const outputTokens = nonNegativeTokenCount(usage?.outputTokens);
    const thoughtsTokens = nonNegativeTokenCount(usage?.thoughtsTokens);
    const inputRate = pricing?.inputPerMillion ?? DEFAULT_PRICING.inputPerMillion;
    const outputRate = pricing?.outputPerMillion ?? DEFAULT_PRICING.outputPerMillion;

    const cost = ((promptTokens * inputRate) + ((outputTokens + thoughtsTokens) * outputRate)) / 1_000_000;
    return Number(cost.toFixed(8));
}

/**
 * Create a rolling UTC-day token and cost budget tracker.
 * @param {{ maxTokens?: number, maxCostUsd?: number, env?: NodeJS.ProcessEnv, now?: () => number, pricing?: object }} [options]
 */
export function createAiBudget(options = {}) {
    const envConfig = readAiBudgetConfig(options.env ?? process.env);
    const maxTokens = options.maxTokens ?? envConfig.maxTokens;
    const maxCostUsd = options.maxCostUsd ?? envConfig.maxCostUsd;
    const now = options.now ?? (() => Date.now());
    const pricing = options.pricing ?? DEFAULT_PRICING;

    let day = new Date(now()).toISOString().slice(0, 10);
    let tokens = 0;
    let costUsd = 0;

    function syncDay() {
        const currentDay = new Date(now()).toISOString().slice(0, 10);
        if (currentDay !== day) {
            day = currentDay;
            tokens = 0;
            costUsd = 0;
        }
    }

    function canSpend() {
        syncDay();
        if (tokens >= maxTokens) {
            return { allowed: false, reason: 'Daily AI token cap reached' };
        }
        if (costUsd >= maxCostUsd) {
            return { allowed: false, reason: 'Daily AI cost cap reached' };
        }
        return { allowed: true };
    }

    function record(usage = {}) {
        syncDay();
        const promptTokens = nonNegativeTokenCount(usage?.promptTokens);
        const outputTokens = nonNegativeTokenCount(usage?.outputTokens);
        const thoughtsTokens = nonNegativeTokenCount(usage?.thoughtsTokens);
        const estimatedCostUsd = estimateCostUsd(
            { promptTokens, outputTokens, thoughtsTokens },
            pricing
        );

        tokens += promptTokens + outputTokens + thoughtsTokens;
        costUsd = Number((costUsd + estimatedCostUsd).toFixed(8));
        return { tokens, costUsd, estimatedCostUsd };
    }

    function snapshot() {
        syncDay();
        return { day, tokens, costUsd, maxTokens, maxCostUsd };
    }

    return {
        canSpend,
        record,
        snapshot
    };
}

let sharedAiBudget = null;

/**
 * Shared daily AI budget for interpret and help.
 */
export function getSharedAiBudget(options = {}) {
    if (!sharedAiBudget) {
        sharedAiBudget = createAiBudget(options);
    }
    return sharedAiBudget;
}

/**
 * Reset the shared budget instance (tests).
 */
export function resetSharedAiBudget(options = {}) {
    sharedAiBudget = createAiBudget(options);
    return sharedAiBudget;
}
