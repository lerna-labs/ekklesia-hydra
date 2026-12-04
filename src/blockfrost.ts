import {inspect} from 'node:util';

/**
 * A BLOCKFROST_API_KEY value that starts with http:// or https:// is the full
 * base URL of a Blockfrost-compatible API (Mesh's BlockfrostProvider reads it
 * the same way). Anything else is a Blockfrost project id.
 */
export function isBlockfrostBaseUrl(key: string): boolean {
    return /^https?:\/\//i.test(key);
}

/** Base URL and request headers for a raw Blockfrost call made with `key`. */
export function blockfrostRequestOptions(key: string): { base: string; headers: Record<string, string> } {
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
export function blockfrostGet(key: string, path: string): Promise<Response> {
    const {base, headers} = blockfrostRequestOptions(key);
    return fetch(`${base}${path}`, {headers});
}

/** The parts of the configured value that must never reach a log or a response. */
function secretsOf(key: string): string[] {
    const secrets = [key, key.replace(/\/+$/, '')];
    if (isBlockfrostBaseUrl(key)) {
        try {
            const url = new URL(key);
            secrets.push(url.hostname, url.username, url.password, ...url.searchParams.values());
            const path = url.pathname.replace(/\/+$/, '');
            if (path) secrets.push(path);
        } catch {
            // an unparseable value is already covered by the whole-value entries
        }
    }
    return secrets.filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
}

/** Replace every occurrence of the configured key, or of the parts of a base URL, in `text`. */
export function redactBlockfrost(text: string, key: string | undefined = process.env.BLOCKFROST_API_KEY): string {
    if (!key) return text;
    // Case-insensitive: a hostname is lower-cased by the URL parser and by resolver errors.
    return secretsOf(key).reduce(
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
