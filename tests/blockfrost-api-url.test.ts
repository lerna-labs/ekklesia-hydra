/**
 * Coverage for: BLOCKFROST_API_URL, a Blockfrost-compatible base URL that gets
 * the project_id header from BLOCKFROST_API_KEY. A local stub server shows the
 * normalised path and the header on the raw requests, the health probe and a
 * Mesh provider call, and the redaction of both variables.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@lerna-labs/hydra-sdk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lerna-labs/hydra-sdk')>();
    return {
        ...actual,
        getAdmin: vi.fn(async () => ({ addresses: { enterpriseAddressBech32: 'addr_test1admin' } })),
    };
});

vi.mock('../src/helpers.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/helpers.js')>();
    return { ...actual, IPFS_API_URL: undefined, TRP_URL: undefined };
});

import ballotRouter from '../src/routes/ballot.js';
import { getHealthProbes, __resetHealthDetailForTests } from '../src/health-detail.js';
import {
    blockfrostApiUrl,
    blockfrostConfigProblem,
    blockfrostGet,
    blockfrostRequestOptions,
    createBlockfrostProvider,
    redactBlockfrost,
} from '../src/blockfrost.js';

const KEY = 'preprodSECRETPROJECTID0123456789ab';
const TX_HASH = 'b'.repeat(64);

interface Seen { path: string; projectId: string | undefined }

let server: Server;
let origin: string;
let seen: Seen[];

beforeAll(async () => {
    server = createServer((req, res) => {
        seen.push({ path: req.url ?? '', projectId: req.headers['project_id'] as string | undefined });
        const path = req.url ?? '';
        const body = path.endsWith('/genesis') ? { slot_length: 1 }
            : path.endsWith('/blocks/latest') ? { slot: 1_000_000, time: 1_700_000_000 }
            : [];
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => { server.close(); });

const ENV = ['BLOCKFROST_API_KEY', 'BLOCKFROST_API_URL'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
    seen = [];
    for (const name of ENV) { saved[name] = process.env[name]; delete process.env[name]; }
    __resetHealthDetailForTests();
});

afterEach(() => {
    vi.restoreAllMocks();
    for (const name of ENV) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
    }
});

describe('blockfrostApiUrl', () => {
    it('is undefined when unset or blank', () => {
        expect(blockfrostApiUrl()).toBeUndefined();
        process.env.BLOCKFROST_API_URL = '  ';
        expect(blockfrostApiUrl()).toBeUndefined();
    });

    it('ends in exactly /api/v0 with or without the suffix and a trailing slash', () => {
        for (const value of ['https://h.test', 'https://h.test/', 'https://h.test/api/v0', 'https://h.test/api/v0/', 'https://h.test/api/v0//']) {
            process.env.BLOCKFROST_API_URL = value;
            expect(blockfrostApiUrl()).toBe('https://h.test/api/v0');
        }
        process.env.BLOCKFROST_API_URL = 'https://h.test/prefix';
        expect(blockfrostApiUrl()).toBe('https://h.test/prefix/api/v0');
    });
});

describe('blockfrostRequestOptions with BLOCKFROST_API_URL', () => {
    it('sends project_id with a key and nothing without one', () => {
        process.env.BLOCKFROST_API_URL = 'https://h.test/api/v0/';
        expect(blockfrostRequestOptions(KEY)).toEqual({ base: 'https://h.test/api/v0', headers: { project_id: KEY } });
        expect(blockfrostRequestOptions(undefined)).toEqual({ base: 'https://h.test/api/v0', headers: {} });
    });

    it('refuses a key that holds a base URL, without echoing either value', () => {
        process.env.BLOCKFROST_API_URL = 'https://h.test';
        const demeter = 'https://secretlabel.cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
        for (const key of [demeter, `  ${demeter}`]) {
            let message = '';
            try { blockfrostRequestOptions(key); } catch (e) { message = (e as Error).message; }
            expect(message).toContain('BLOCKFROST_API_KEY');
            expect(message).toContain('BLOCKFROST_API_URL');
            expect(message).not.toContain('secretlabel');
            expect(message).not.toContain('h.test');
        }
    });
});

describe('a BLOCKFROST_API_URL that Mesh would not read as a URL', () => {
    it('is parsed once and given a lower-case scheme and host', () => {
        process.env.BLOCKFROST_API_URL = 'HTTPS://PREPROD.INSIGHT.IAGON.COM/';
        expect(blockfrostApiUrl()).toBe('https://preprod.insight.iagon.com/api/v0');
        expect(blockfrostRequestOptions(undefined).base).toBe('https://preprod.insight.iagon.com/api/v0');
    });

    it('gives the Mesh provider a lower-case base URL', () => {
        process.env.BLOCKFROST_API_URL = `HTTP://${origin.slice('http://'.length).toUpperCase()}`;
        const provider = createBlockfrostProvider(undefined) as unknown as { _axiosInstance: { defaults: { baseURL: string } } };
        expect(provider._axiosInstance.defaults.baseURL).toBe(`${origin}/api/v0`);
    });

    for (const bad of ['preprod.insight.iagon.com', 'ftp://preprod.insight.iagon.com', 'not a url']) {
        it(`refuses "${bad}" without echoing it, and nothing is sent`, async () => {
            process.env.BLOCKFROST_API_URL = bad;
            process.env.BLOCKFROST_API_KEY = KEY;
            expect(() => blockfrostRequestOptions(KEY)).toThrow('BLOCKFROST_API_URL');
            expect(() => blockfrostGet(KEY, '/genesis')).toThrow('BLOCKFROST_API_URL');
            expect(() => createBlockfrostProvider(KEY)).toThrow('BLOCKFROST_API_URL');
            expect(blockfrostConfigProblem()).toContain('BLOCKFROST_API_URL');
            expect(blockfrostConfigProblem()).not.toContain(bad);
            const probes = await getHealthProbes();
            expect(probes.blockfrost).toMatchObject({ state: 'down', reason: 'provider_error' });
            expect(seen).toEqual([]);
        });
    }
});

const BLOCKFROST_KEY = `preprod${'A1b2C3d4'.repeat(4)}`;
const KNOWN_KEYS: Array<[string, string, string, string]> = [
    ['Blockfrost', BLOCKFROST_KEY, 'https://cardano-preprod.blockfrost.io', 'https://CARDANO-PREPROD.BLOCKFROST.IO/api/v0'],
    ['Iagon Insight', 'iagi_secretkey123', 'https://preprod.insight.iagon.com/api/v0', 'https://insight.iagon.com'],
    ['Nexus', 'nxs_secretkey123', 'https://nexus.gerowallet.io', 'https://nexus.gerowallet.io/api/v0'],
];

describe('a key with a known provider format', () => {
    for (const [name, key, ownUrl, ownUrl2] of KNOWN_KEYS) {
        it(`${name}: allowed against its own host`, () => {
            for (const url of [ownUrl, ownUrl2]) {
                process.env.BLOCKFROST_API_URL = url;
                expect(blockfrostRequestOptions(key).headers).toEqual({ project_id: key });
                expect(() => createBlockfrostProvider(key)).not.toThrow();
            }
        });

        it(`${name}: refused against another host, naming both variables and the provider but no value`, () => {
            const others = [...KNOWN_KEYS.filter((k) => k[0] !== name).map((k) => k[2]), 'https://nexus.gerowallet.io.evil.test', origin];
            for (const url of others) {
                process.env.BLOCKFROST_API_URL = url;
                let message = '';
                try { blockfrostRequestOptions(key); } catch (e) { message = (e as Error).message; }
                expect(message).toContain('BLOCKFROST_API_KEY');
                expect(message).toContain('BLOCKFROST_API_URL');
                expect(message).toContain(name);
                expect(message).not.toContain(key);
                expect(message).not.toContain(new URL(url).hostname);
                expect(() => createBlockfrostProvider(key)).toThrow(name);
            }
        });

        it(`${name}: the message uses the right article`, () => {
            process.env.BLOCKFROST_API_URL = 'https://other.test';
            const article = name === 'Iagon Insight' ? 'an' : 'a';
            expect(blockfrostConfigProblem()).toBeUndefined();
            process.env.BLOCKFROST_API_KEY = key;
            expect(blockfrostConfigProblem()).toContain(`format of ${article} ${name} key`);
        });

        it(`${name}: no request reaches the stub server, whether from a raw request or the health probe`, async () => {
            process.env.BLOCKFROST_API_URL = origin;
            process.env.BLOCKFROST_API_KEY = key;
            expect(() => blockfrostGet(key, '/genesis')).toThrow(name);
            const probes = await getHealthProbes();
            expect(probes.blockfrost).toMatchObject({ state: 'down', reason: 'provider_error' });
            expect(seen).toEqual([]);
        });
    }

    it('a key with no known format is allowed against any host', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        process.env.BLOCKFROST_API_KEY = 'someNewProviderKey';
        await blockfrostGet('someNewProviderKey', '/genesis');
        expect(seen).toEqual([{ path: '/api/v0/genesis', projectId: 'someNewProviderKey' }]);
        process.env.BLOCKFROST_API_URL = 'https://preprod.insight.iagon.com';
        expect(blockfrostRequestOptions('someNewProviderKey').headers).toEqual({ project_id: 'someNewProviderKey' });
    });
});

describe('requests to a stub server', () => {
    it('blockfrostGet sends the normalised path and the project_id header', async () => {
        process.env.BLOCKFROST_API_URL = `${origin}/`;
        process.env.BLOCKFROST_API_KEY = KEY;
        await blockfrostGet(KEY, '/blocks/latest');
        expect(seen).toEqual([{ path: '/api/v0/blocks/latest', projectId: KEY }]);
    });

    it('blockfrostGet sends no header with a URL and no key', async () => {
        process.env.BLOCKFROST_API_URL = `${origin}/api/v0`;
        await blockfrostGet(undefined, '/genesis');
        expect(seen).toEqual([{ path: '/api/v0/genesis', projectId: undefined }]);
    });

    it('a key holding a base URL is refused by blockfrostGet, the provider and the health probe, and nothing is sent', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        const demeter = 'https://secretlabel.cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
        process.env.BLOCKFROST_API_KEY = demeter;
        expect(() => blockfrostGet(demeter, '/genesis')).toThrow('BLOCKFROST_API_KEY');
        expect(() => createBlockfrostProvider(demeter)).toThrow('BLOCKFROST_API_URL');
        const probes = await getHealthProbes();
        expect(probes.blockfrost).toMatchObject({ state: 'down', reason: 'provider_error' });
        expect(JSON.stringify(probes)).not.toContain('secretlabel');
        expect(seen).toEqual([]);
    });

    it('the Mesh provider built by this repo sends the header on its calls', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        process.env.BLOCKFROST_API_KEY = KEY;
        await createBlockfrostProvider(KEY).fetchUTxOs(TX_HASH, 0).catch(() => undefined);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((s) => s.path.startsWith('/api/v0/') && s.projectId === KEY)).toBe(true);
    });

    it('the Mesh provider sends no header with a URL and no key', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        await createBlockfrostProvider(undefined).fetchUTxOs(TX_HASH, 0).catch(() => undefined);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((s) => s.projectId === undefined)).toBe(true);
    });

    it('the health probe calls /api/v0/blocks/latest with the header', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        process.env.BLOCKFROST_API_KEY = KEY;
        const probes = await getHealthProbes();
        expect(probes.blockfrost).toMatchObject({ state: 'ok' });
        expect(seen).toEqual([{ path: '/api/v0/blocks/latest', projectId: KEY }]);
    });

    it('the health probe works with a URL and no key', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        const probes = await getHealthProbes();
        expect(probes.blockfrost).toMatchObject({ state: 'ok' });
        expect(seen).toEqual([{ path: '/api/v0/blocks/latest', projectId: undefined }]);
    });

    it('POST /prepare/cancel sends the slot lookups to the URL with the header', async () => {
        process.env.BLOCKFROST_API_URL = origin;
        process.env.BLOCKFROST_API_KEY = KEY;
        const layer = (ballotRouter as any).stack.find((l: any) => l.route?.path === '/prepare/cancel' && l.route.methods.post);
        const res = { status() { return this; }, json() { return this; } };
        await layer.route.stack[0].handle({
            body: {
                namespace: 'vote.test',
                votingWindowOpen: '2099-01-01T00:00:00Z',
                definitionUtxo: { txHash: TX_HASH, outputIndex: 0 },
                instanceUtxo: { txHash: TX_HASH, outputIndex: 1 },
            },
        }, res);
        const paths = seen.map((s) => s.path);
        expect(paths).toContain('/api/v0/genesis');
        expect(paths).toContain('/api/v0/blocks/latest');
        expect(seen.every((s) => s.projectId === KEY)).toBe(true);
    });
});

describe('redactBlockfrost with BLOCKFROST_API_URL', () => {
    it('removes the key, and the host, path and credentials of the URL', () => {
        process.env.BLOCKFROST_API_KEY = KEY;
        process.env.BLOCKFROST_API_URL = 'https://user:pw123@node.example.test/tokenpath?apikey=qsecret';
        const text = `key ${KEY} GET https://user:pw123@node.example.test/tokenpath/api/v0/x ENOTFOUND node.example.test /tokenpath pw123 qsecret`;
        const out = redactBlockfrost(text);
        for (const secret of [KEY, 'node.example.test', 'tokenpath', 'pw123', 'qsecret']) {
            expect(out).not.toContain(secret);
        }
    });

    it('redacts the URL when no key is set', () => {
        process.env.BLOCKFROST_API_URL = 'https://node.example.test/api/v0';
        expect(redactBlockfrost('refused by node.example.test')).toBe('refused by [redacted]');
    });

    it('treats a whitespace-only URL as unset', () => {
        process.env.BLOCKFROST_API_KEY = KEY;
        process.env.BLOCKFROST_API_URL = '   ';
        expect(redactBlockfrost('a   b')).toBe('a   b');
    });

    it('redacts the host of a URL with leading whitespace', () => {
        process.env.BLOCKFROST_API_URL = '  https://secretlabel.node.example.test/api/v0';
        const out = redactBlockfrost('getaddrinfo ENOTFOUND secretlabel.node.example.test');
        expect(out).not.toContain('secretlabel');
    });
});
