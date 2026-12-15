/**
 * Coverage for: the deposit path (Wrangler.depositResilient, which reaches Mesh's
 * BlockfrostProvider) must not keep or log a Blockfrost key or base URL. The failure
 * is stored as the deposit error, which GET /health and the persisted session expose.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

const DEMETER_LABEL = 'abcdefSECRETdemeterkey123456789';
const DEMETER_URL = `https://${DEMETER_LABEL}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`;

vi.mock('@lerna-labs/hydra-sdk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lerna-labs/hydra-sdk')>();
    class FakeWrangler {
        // Mesh throws a JSON string, {data, headers, status}, for an HTTP error response.
        depositResilient() {
            return Promise.reject(JSON.stringify({
                data: { message: `no route for ${DEMETER_LABEL.toLowerCase()}.cardano-preprod.blockfrost-m1.dmtr.host` },
                headers: { 'content-type': 'application/json' },
                status: 502,
            }));
        }
    }
    return { ...actual, Wrangler: FakeWrangler };
});

import { runDeposits, getDepositInfo } from '../src/routes/lifecycle.js';

describe('deposit failure through the Wrangler path', () => {
    let savedKey: string | undefined;

    afterEach(() => {
        vi.restoreAllMocks();
        if (savedKey === undefined) delete process.env.BLOCKFROST_API_KEY;
        else process.env.BLOCKFROST_API_KEY = savedKey;
    });

    it('stores and logs the deposit error with the host-label key redacted', async () => {
        savedKey = process.env.BLOCKFROST_API_KEY;
        process.env.BLOCKFROST_API_KEY = DEMETER_URL;
        const logged: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });

        await runDeposits([{ txHash: 'c'.repeat(64), outputIndex: 0 }], {} as any, 1_000);

        const info = getDepositInfo();
        expect(info.status).toBe('FAILED');
        expect(info.error).toContain('502');
        expect(info.error).not.toContain('dmtr.host');
        expect(info.error?.toLowerCase()).not.toContain(DEMETER_LABEL.toLowerCase());
        expect(logged.join('\n').toLowerCase()).not.toContain(DEMETER_LABEL.toLowerCase());
    });
});
