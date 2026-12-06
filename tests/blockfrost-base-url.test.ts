/**
 * Coverage for: BLOCKFROST_API_KEY holding either a Blockfrost project id or the
 * full base URL of a Blockfrost-compatible API. Every raw Blockfrost call made by
 * the L1 ballot handlers (/genesis, /blocks/latest, /txs/{hash}/utxos) must use
 * the base URL when one is configured, and the key must never reach a response
 * or a log line.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const providerArgs: unknown[][] = [];
const fetchUTxOsResult: { value: unknown[] } = { value: [] };

vi.mock('@meshsdk/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@meshsdk/core')>();
    class FakeBlockfrostProvider {
        constructor(...args: unknown[]) { providerArgs.push(args); }
        fetchUTxOs() { return Promise.resolve(fetchUTxOsResult.value); }
    }
    return { ...actual, BlockfrostProvider: FakeBlockfrostProvider };
});

vi.mock('@lerna-labs/hydra-sdk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lerna-labs/hydra-sdk')>();
    return {
        ...actual,
        getAdmin: vi.fn(async () => ({ addresses: { enterpriseAddressBech32: 'addr_test1admin' } })),
    };
});

import ballotRouter from '../src/routes/ballot.js';
import { hydraMonitor } from '../src/helpers.js';
import { blockfrostRequestOptions, redactBlockfrost } from '../src/blockfrost.js';
import { BALLOT_DEFINITION_PREFIX } from '../src/types.js';

function findHandler(path: string): (req: any, res: any) => Promise<any> {
    const layer = (ballotRouter as any).stack.find(
        (l: any) => l.route?.path === path && l.route.methods.post,
    );
    if (!layer) throw new Error(`POST ${path} route not found on ballotRouter`);
    return layer.route.stack[0].handle;
}

function makeRes() {
    return {
        statusCode: undefined as number | undefined,
        body: undefined as any,
        status(code: number) { this.statusCode = code; return this; },
        json(body: any) { this.body = body; return this; },
    };
}

const DEMETER_LABEL = 'abcdefSECRETdemeterkey123456789';
const DEMETER_URL = `https://${DEMETER_LABEL}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`;
const PROJECT_ID = 'preprodSECRETPROJECTID0123456789ab';
const TX_HASH = 'b'.repeat(64);

interface Call { url: string; headers: Record<string, string> }

describe('blockfrostRequestOptions', () => {
    it('uses a base URL as given, with no project_id header', () => {
        expect(blockfrostRequestOptions(DEMETER_URL)).toEqual({ base: DEMETER_URL, headers: {} });
        expect(blockfrostRequestOptions('http://127.0.0.1:8000/api/v0/')).toEqual({ base: 'http://127.0.0.1:8000/api/v0', headers: {} });
    });

    it('derives the blockfrost.io host from a project id prefix and sends project_id', () => {
        for (const [key, host] of [['mainnetABC', 'cardano-mainnet'], ['preprodABC', 'cardano-preprod'], ['previewABC', 'cardano-preview'], ['otherABC', 'cardano-preview']]) {
            expect(blockfrostRequestOptions(key)).toEqual({
                base: `https://${host}.blockfrost.io/api/v0`,
                headers: { project_id: key },
            });
        }
    });
});

describe('redactBlockfrost', () => {
    it('removes a project id', () => {
        expect(redactBlockfrost(`bad key ${PROJECT_ID} here`, PROJECT_ID)).toBe('bad key [redacted] here');
    });

    it('removes the whole URL, its host and its path secrets', () => {
        const key = 'https://user:pw123@node.example.test/tokenpath/v0?apikey=qsecret';
        const text = `GET ${key}/blocks/latest failed; ENOTFOUND node.example.test; /tokenpath/v0; user pw123 qsecret`;
        const out = redactBlockfrost(text, key);
        for (const secret of ['node.example.test', 'tokenpath', 'pw123', 'qsecret', 'user']) {
            expect(out).not.toContain(secret);
        }
    });

    it('leaves text alone when no key is configured', () => {
        expect(redactBlockfrost('plain', '')).toBe('plain');
        expect(redactBlockfrost('plain', undefined)).toBe('plain');
    });
});

describe('raw Blockfrost calls in the L1 ballot handlers', () => {
    let calls: Call[];
    let savedKey: string | undefined;
    let logged: unknown[][];

    beforeEach(() => {
        providerArgs.length = 0;
        fetchUTxOsResult.value = [];
        calls = [];
        logged = [];
        savedKey = process.env.BLOCKFROST_API_KEY;
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logged.push(args); });
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
            calls.push({ url, headers: init?.headers ?? {} });
            const path = new URL(url).pathname;
            const body = path.endsWith('/genesis') ? { slot_length: 1 }
                : path.endsWith('/blocks/latest') ? { slot: 1_000_000, time: 1_700_000_000 }
                : [{ outputs: [{ output_index: 0, inline_datum: 'd87980' }] }];
            return { ok: true, status: 200, json: async () => body };
        }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        if (savedKey === undefined) delete process.env.BLOCKFROST_API_KEY;
        else process.env.BLOCKFROST_API_KEY = savedKey;
    });

    const cancelBody = {
        namespace: 'vote.test',
        votingWindowOpen: '2099-01-01T00:00:00Z',
        definitionUtxo: { txHash: TX_HASH, outputIndex: 0 },
        instanceUtxo: { txHash: TX_HASH, outputIndex: 1 },
    };

    it('POST /prepare/cancel sends /genesis and /blocks/latest to the base URL with no project_id', async () => {
        process.env.BLOCKFROST_API_KEY = DEMETER_URL;
        await findHandler('/prepare/cancel')({ body: cancelBody }, makeRes());

        expect(providerArgs[0]).toEqual([DEMETER_URL]);
        const urls = calls.map((c) => c.url);
        expect(urls).toContain(`${DEMETER_URL}/genesis`);
        expect(urls).toContain(`${DEMETER_URL}/blocks/latest`);
        expect(urls.every((u) => u.startsWith(DEMETER_URL))).toBe(true);
        expect(calls.every((c) => c.headers.project_id === undefined)).toBe(true);
    });

    it('POST /prepare/cancel with a project id still calls blockfrost.io with the project_id header', async () => {
        process.env.BLOCKFROST_API_KEY = PROJECT_ID;
        await findHandler('/prepare/cancel')({ body: cancelBody }, makeRes());

        expect(calls.map((c) => c.url)).toEqual(expect.arrayContaining([
            'https://cardano-preprod.blockfrost.io/api/v0/genesis',
            'https://cardano-preprod.blockfrost.io/api/v0/blocks/latest',
        ]));
        expect(calls.every((c) => c.headers.project_id === PROJECT_ID)).toBe(true);
    });

    function armHandoff() {
        vi.spyOn(hydraMonitor, 'headStatus', 'get').mockReturnValue('OPEN');
        fetchUTxOsResult.value = [{
            input: { txHash: TX_HASH, outputIndex: 0 },
            output: { address: 'addr_test1src', amount: [{ unit: `${'0'.repeat(56)}${BALLOT_DEFINITION_PREFIX}aa`, quantity: '1' }] },
        }];
    }

    it('POST /prepare/handoff reads /txs/{hash}/utxos from the base URL with no project_id', async () => {
        armHandoff();
        process.env.BLOCKFROST_API_KEY = DEMETER_URL;
        await findHandler('/prepare/handoff')({ body: { definitionUtxo: { txHash: TX_HASH, outputIndex: 0 } } }, makeRes());

        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe(`${DEMETER_URL}/txs/${TX_HASH}/utxos`);
        expect(calls[0].headers.project_id).toBeUndefined();
    });

    it('POST /prepare/handoff with a project id still reads blockfrost.io with the project_id header', async () => {
        armHandoff();
        process.env.BLOCKFROST_API_KEY = PROJECT_ID;
        await findHandler('/prepare/handoff')({ body: { definitionUtxo: { txHash: TX_HASH, outputIndex: 0 } } }, makeRes());

        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe(`https://cardano-preprod.blockfrost.io/api/v0/txs/${TX_HASH}/utxos`);
        expect(calls[0].headers.project_id).toBe(PROJECT_ID);
    });

    it('does not put the key or the base URL in the response or the log when a request fails', async () => {
        process.env.BLOCKFROST_API_KEY = DEMETER_URL;
        const failure = new TypeError('fetch failed', {
            cause: new Error(`getaddrinfo ENOTFOUND ${DEMETER_LABEL}.cardano-preprod.blockfrost-m1.dmtr.host (${DEMETER_URL}/genesis)`),
        });
        vi.stubGlobal('fetch', vi.fn(async () => { throw failure; }));
        const res = makeRes();
        await findHandler('/prepare/cancel')({ body: cancelBody }, res);

        expect(res.statusCode).toBe(500);
        const surfaced = JSON.stringify(res.body) + logged.map((a) => a.map(String).join(' ')).join('\n');
        expect(logged.length).toBeGreaterThan(0);
        expect(surfaced).not.toContain(DEMETER_LABEL);
        expect(surfaced).not.toContain('dmtr.host');
    });

    it('redacts the message of a thrown error that carries a project id', async () => {
        process.env.BLOCKFROST_API_KEY = PROJECT_ID;
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(`rejected ${PROJECT_ID}`); }));
        const res = makeRes();
        await findHandler('/prepare/cancel')({ body: cancelBody }, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.message).toBe('rejected [redacted]');
        expect(logged.map((a) => a.map(String).join(' ')).join('\n')).not.toContain(PROJECT_ID);
    });
});
