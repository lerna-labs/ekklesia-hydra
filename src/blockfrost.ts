import {inspect} from 'node:util';
import {BlockfrostProvider} from '@meshsdk/core';

/**
 * A BLOCKFROST_API_KEY value that starts with http:// or https:// is the full
 * base URL of a Blockfrost-compatible API (Mesh's BlockfrostProvider reads it
 * the same way). Anything else is a Blockfrost project id.
 */
export function isBlockfrostBaseUrl(key: string): boolean {
    return /^https?:\/\//i.test(key);
}

/** True when BLOCKFROST_API_KEY or BLOCKFROST_API_URL is set. */
export function hasBlockfrostConfig(): boolean {
    return Boolean(process.env.BLOCKFROST_API_KEY || blockfrostApiUrl());
}

/** Message for a handler or guard that finds neither variable set. */
export const BLOCKFROST_CONFIG_MISSING = 'Missing required environment variable: BLOCKFROST_API_KEY or BLOCKFROST_API_URL';

/** Message for BLOCKFROST_API_KEY holding a base URL while BLOCKFROST_API_URL is set. */
export const BLOCKFROST_KEY_IS_URL = 'BLOCKFROST_API_KEY must hold only the key when BLOCKFROST_API_URL is set';

/** True when BLOCKFROST_API_URL is set and BLOCKFROST_API_KEY holds a base URL, which would be sent as the project_id header. */
export function blockfrostKeyIsUrl(key: string | undefined = process.env.BLOCKFROST_API_KEY): boolean {
    return Boolean(blockfrostApiUrl() && key && isBlockfrostBaseUrl(key.trim()));
}

/** Why the Blockfrost configuration cannot be used, without any configured value; undefined when it can. */
export function blockfrostConfigProblem(): string | undefined {
    if (!hasBlockfrostConfig()) return BLOCKFROST_CONFIG_MISSING;
    return blockfrostKeyIsUrl() ? BLOCKFROST_KEY_IS_URL : undefined;
}

/** BLOCKFROST_API_URL normalised to end in exactly /api/v0, or undefined when unset. */
export function blockfrostApiUrl(): string | undefined {
    const url = process.env.BLOCKFROST_API_URL?.trim();
    if (!url) return undefined;
    return `${url.replace(/\/+$/, '').replace(/\/api\/v0$/i, '').replace(/\/+$/, '')}/api/v0`;
}

/**
 * Base URL and request headers for a raw Blockfrost call. BLOCKFROST_API_URL,
 * when set, is the base and carries `key` as project_id when there is one.
 * Otherwise `key` is a project id or, starting with http(s)://, a base URL.
 */
export function blockfrostRequestOptions(
    key: string | undefined,
    apiUrl: string | undefined = blockfrostApiUrl(),
): { base: string; headers: Record<string, string> } {
    if (apiUrl) {
        if (blockfrostKeyIsUrl(key)) throw new Error(BLOCKFROST_KEY_IS_URL);
        return {base: apiUrl, headers: key ? {project_id: key} : {}};
    }
    if (!key) throw new Error(BLOCKFROST_CONFIG_MISSING);
    if (isBlockfrostBaseUrl(key)) {
        return {base: key.replace(/\/+$/, ''), headers: {}};
    }
    const networkPrefix = key.startsWith('mainnet')
        ? 'cardano-mainnet'
        : key.startsWith('preprod')
            ? 'cardano-preprod'
            : 'cardano-preview';
    return {base: `https://${networkPrefix}.blockfrost.io/api/v0`, headers: {project_id: key}};
}

/** Raw GET against the configured Blockfrost API. `path` starts with a slash. */
export function blockfrostGet(key: string | undefined, path: string): Promise<Response> {
    const {base, headers} = blockfrostRequestOptions(key);
    return fetch(`${base}${path}`, {headers});
}

/**
 * Mesh provider for the configured Blockfrost API. Mesh's BlockfrostProvider
 * takes one string and, given a URL, sends no headers, so with
 * BLOCKFROST_API_URL the key is added to its HTTP client afterwards. The
 * `_axiosInstance` field is private in @meshsdk/provider 1.9.0-beta.101 (the
 * version @meshsdk/core 1.9.1 pins); re-check it when Mesh is bumped.
 */
export function createBlockfrostProvider(key: string | undefined): BlockfrostProvider {
    const apiUrl = blockfrostApiUrl();
    if (!apiUrl) return new BlockfrostProvider(key as string);
    if (blockfrostKeyIsUrl(key)) throw new Error(BLOCKFROST_KEY_IS_URL);
    const provider = new BlockfrostProvider(apiUrl);
    if (key) {
        (provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })
            ._axiosInstance.defaults.headers.common['project_id'] = key;
    }
    return provider;
}

/** The parts of a configured value that must never reach a log or a response. */
function secretsOf(...values: Array<string | undefined>): string[] {
    const secrets: string[] = [];
    for (const value of values) {
        if (!value) continue;
        secrets.push(value, value.replace(/\/+$/, ''));
        if (isBlockfrostBaseUrl(value)) {
            try {
                const url = new URL(value);
                secrets.push(url.hostname, url.username, url.password, ...url.searchParams.values());
                const path = url.pathname.replace(/\/+$/, '');
                if (path) secrets.push(path);
            } catch {
                // an unparseable value is already covered by the whole-value entries
            }
        }
    }
    return secrets.filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
}

/** Replace every occurrence of the configured key and URL, or of the parts of a base URL, in `text`. */
export function redactBlockfrost(
    text: string,
    key: string | undefined = process.env.BLOCKFROST_API_KEY,
    apiUrl: string | undefined = process.env.BLOCKFROST_API_URL?.trim(),
): string {
    if (!key && !apiUrl) return text;
    // Case-insensitive: a hostname is lower-cased by the URL parser and by resolver errors.
    return secretsOf(key, apiUrl).reduce(
        (out, secret) => out.replace(new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[redacted]'),
        text,
    );
}

/** `inspect(err)` with the Blockfrost key redacted, for log lines. */
export function redactedLog(err: unknown): string {
    return redactBlockfrost(inspect(err, {depth: 6}));
}

/** The message of a caught value with the Blockfrost key redacted; undefined when it has none. */
export function redactedMessage(err: unknown): string | undefined {
    const message = (err as { message?: unknown } | null | undefined)?.message;
    return typeof message === 'string' && message ? redactBlockfrost(message) : undefined;
}

/** The message of a caught value, or the value itself as text, with the Blockfrost key redacted. */
export function redactedText(err: unknown): string {
    return redactedMessage(err) ?? redactBlockfrost(typeof err === 'string' ? err : inspect(err));
}
