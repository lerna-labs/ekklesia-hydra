/**
 * POST /settle/burn answers only after the burns it queued are applied
 * (SnapshotConfirmed), so `remaining` no longer counts the tokens it just
 * burned. Drives the route handler with the head, the TRP client and the
 * enqueue step mocked; the queue is the real one.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hoisted = vi.hoisted(() => {
    const stagingDir = `${process.env.TMPDIR ?? '/tmp'}/settle-burn-${process.pid}`;
    process.env.IPFS_STAGING_DIR = stagingDir;
    return { headTokens: new Set<string>(), stagingDir };
});

vi.mock('@lerna-labs/hydra-sdk', async (orig) => ({
    ...(await orig<typeof import('@lerna-labs/hydra-sdk')>()),
    createNativeScript: () => ({ scriptCbor: 'aa', scriptHash: 'p'.repeat(56) }),
    Wrangler: class {
        http = {
            getSnapshotUtxo: async () => Object.fromEntries([...hoisted.headTokens].map((name, i) => [
                `${'0'.repeat(63)}${i}#0`,
                {
                    address: 'addr_test1',
                    value: { lovelace: 1, ['p'.repeat(56)]: { [name]: 1 } },
                    inlineDatum: {
                        constructor: 0,
                        fields: [{ bytes: 'aa' }, { int: 1 }, { bytes: 'bb' }, { bytes: 'cc' }, { bytes: '' }],
                    },
                },
            ])),
        };
    },
}));

vi.mock('../src/helpers.js', async (orig) => ({
    ...(await orig<typeof import('../src/helpers.js')>()),
    initialize: async () => ({
        admin_wallet: { addresses: { enterpriseAddressBech32: 'addr_test1' }, signTx: async (t: string) => t },
        client: { countVoteTx: async () => ({ tx: 'aa' }) },
    }),
    // Resolves at TxValid, as the real one does.
    enqueueAndWait: async ({ id }: { id: string }) => ({ txHash: `hash-${id}` }),
}));

import { promises as fs } from 'node:fs';
import { txQueue } from '../src/helpers.js';
import router from '../src/routes/settlement.js';

const TOKEN = 'a'.repeat(58);

async function callBurn() {
    const layer = (router as any).stack.find((l: any) => l.route?.path === '/settle/burn' && l.route.methods.post);
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    let body: any;
    const res: any = { status: () => res, json: (b: any) => { body = b; return res; } };
    await handler({}, res);
    return body;
}

beforeEach(async () => {
    await fs.mkdir(hoisted.stagingDir, { recursive: true });
    hoisted.headTokens = new Set([TOKEN]);
    vi.spyOn(txQueue, 'isDrained').mockReturnValue(true);
});

afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(hoisted.stagingDir, { recursive: true, force: true });
});

describe('POST /settle/burn', () => {
    it('reports remaining 0 once the burn is applied, not while it is only accepted', async () => {
        // The snapshot confirming the burn removes the token and marks the entry applied,
        // emitted from the route's own wait so it cannot fire before anything listens.
        const realWait = txQueue.waitForApplied.bind(txQueue);
        vi.spyOn(txQueue, 'waitForApplied').mockImplementation((id) => {
            const applied = realWait(id);
            hoisted.headTokens.clear();
            txQueue.emit('applied', { id, txHash: `hash-${id}` });
            return applied;
        });

        const body = await callBurn();
        expect(body.data).toMatchObject({ burned: 1, failed: 0, remaining: 0, total: 1 });
    });

    it('counts a burn whose applied-wait fails as failed', async () => {
        vi.spyOn(txQueue, 'waitForApplied').mockRejectedValue(new Error('Timeout waiting for SnapshotConfirmed'));
        const body = await callBurn();
        expect(body.data).toMatchObject({ burned: 0, failed: 1, remaining: 1, total: 1 });
    });
});
