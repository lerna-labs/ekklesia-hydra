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

/** Known key formats and the hosts that issue them. A key matching none is allowed to any host. */
const KNOWN_KEY_FORMATS: Array<{name: string; key: RegExp; host: (hostname: string) => boolean}> = [
    {name: 'Blockfrost', key: /^(mainnet|preprod|preview)[0-9A-Za-z]{32}$/, host: (h) => h === 'blockfrost.io' || h.endsWith('.blockfrost.io')},
    {name: 'Iagon Insight', key: /^iagi_/, host: (h) => h === 'insight.iagon.com' || h.endsWith('.insight.iagon.com')},
    {name: 'Nexus', key: /^nxs_/, host: (h) => h === 'nexus.gerowallet.io'},
];

/** The provider whose key format `key` has, when BLOCKFROST_API_URL points at a host that is not that provider's. */
function blockfrostKeyMismatch(key: string | undefined): string | undefined {
    const apiUrl = blockfrostApiUrl();
    const trimmed = key?.trim();
    if (!apiUrl || !trimmed) return undefined;
    const known = KNOWN_KEY_FORMATS.find((f) => f.key.test(trimmed));
    if (!known) return undefined;
    return known.host(new URL(apiUrl).hostname) ? undefined : known.name;
}

/** Why `key` must not be sent to BLOCKFROST_API_URL, without any configured value; undefined when it can be. */
export function blockfrostKeyProblem(key: string | undefined = process.env.BLOCKFROST_API_KEY): string | undefined {
    if (blockfrostKeyIsUrl(key)) return BLOCKFROST_KEY_IS_URL;
    const provider = blockfrostKeyMismatch(key);
    return provider
        ? `BLOCKFROST_API_KEY has the format of ${/^[aeiou]/i.test(provider) ? 'an' : 'a'} ${provider} key, but the host of BLOCKFROST_API_URL is not ${provider}'s`
        : undefined;
}

/** Why the Blockfrost configuration cannot be used, without any configured value; undefined when it can. */
export function blockfrostConfigProblem(): string | undefined {
    try {
        if (!hasBlockfrostConfig()) return BLOCKFROST_CONFIG_MISSING;
        return blockfrostKeyProblem();
    } catch (err) {
        return (err as Error).message;
    }
}

/** Message for a BLOCKFROST_API_URL that is not an http or https URL. */
export const BLOCKFROST_URL_INVALID = 'BLOCKFROST_API_URL must be an http:// or https:// URL';

/** True when BLOCKFROST_API_URL holds anything but whitespace, valid or not. */
export function blockfrostUrlIsSet(): boolean {
    return Boolean(process.env.BLOCKFROST_API_URL?.trim());
}

/**
 * BLOCKFROST_API_URL parsed once and normalised to end in exactly /api/v0, with
 * a lower-case scheme and host (Mesh reads only a lower-case http prefix as a
 * URL). Undefined when unset; throws, without the value, when it is not an
 * http or https URL.
 */
export function blockfrostApiUrl(): string | undefined {
    const raw = process.env.BLOCKFROST_API_URL?.trim();
    if (!raw) return undefined;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(BLOCKFROST_URL_INVALID);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(BLOCKFROST_URL_INVALID);
    url.pathname = `${url.pathname.replace(/\/+$/, '').replace(/\/api\/v0$/i, '').replace(/\/+$/, '')}/api/v0`;
    url.hash = '';
    return url.toString();
}

/**
 * Base URL and request headers for a raw Blockfrost call. BLOCKFROST_API_URL,
 * when set, is the base and carries `key` as project_id when there is one.
 * Otherwise `key` is a project id or, starting with http(s)://, a base URL.
 */
export function blockfrostRequestOptions(key: string | undefined): { base: string; headers: Record<string, string> } {
    const apiUrl = blockfrostApiUrl();
    if (apiUrl) {
        const problem = blockfrostKeyProblem(key);
        if (problem) throw new Error(problem);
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
    const problem = blockfrostKeyProblem(key);
    if (problem) throw new Error(problem);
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
