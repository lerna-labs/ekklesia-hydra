/**
 * First votes from different voters all spend the one ballot-token UTxO.
 * Drives the real /vote and /register handlers, queue and queue worker against
 * a fake head and a fake TRP. As in production, the TRP sees a UTxO only once a
 * snapshot is confirmed, and a little after the middleware does.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { bech32 } from 'bech32';

const hoisted = vi.hoisted(() => {
    const stagingDir = `${process.env.TMPDIR ?? '/tmp'}/first-votes-${process.pid}`;
    process.env.IPFS_STAGING_DIR = stagingDir;
    return { stagingDir, head: null as any };
});

const ADMIN = 'addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp';
const BALLOT_POLICY = '11'.repeat(28);
const BALLOT_TOKEN = '00259a20' + 'ab'.repeat(28);

const TX_VALID_MS = 5;
const SNAPSHOT_MS = 20;
const TRP_LAG_MS = 30;

type Behaviour = 'swallow' | 'reject';

let heads = 0;

/** Ledger, confirmed-snapshot broadcast and the TRP's delayed view of it. */
class FakeHead {
    ws = Object.assign(new EventEmitter(), { send: (msg: any) => this.onNewTx(msg) });
    trpBallotRef = `${(++heads).toString(16).padStart(64, '0')}#1`;
    ledger = new Set([this.trpBallotRef]);
    /** Asset name of a voter to how the head treats its next tx. */
    behaviour = new Map<string, Behaviour>();
    voterRefs = new Map<string, string>();
    minted: string[] = [];
    accepted = 0;
    resolving = 0;
    maxResolvingCast = 0;
    trpHangsFor = new Set<string>();
    trpFrozen = false;

    private onNewTx(msg: any) {
        const tx = deserializeTx(msg.transaction.cborHex);
        const txId = tx.body().hash() as string;
        const refs = tx.body().inputs().values().map((i: any) => `${i.transactionId()}#${i.index()}`);
        const mint = tx.body().mint();
        const name = mint ? [...mint.keys()][0].slice(56) : null;

        const behaviour = name ? this.behaviour.get(name) : undefined;
        if (name) this.behaviour.delete(name);
        if (behaviour === 'swallow') return;
        if (behaviour === 'reject') return this.invalid(txId, 'ScriptWitnessNotValidatingUTXOW');
        if (!refs.every((r: string) => this.ledger.has(r))) {
            return this.invalid(txId, 'ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"');
        }

        refs.forEach((r: string) => this.ledger.delete(r));
        this.ledger.add(`${txId}#0`);
        if (name) this.ledger.add(`${txId}#1`);
        this.accepted++;
        if (name) this.minted.push(name);
        setTimeout(() => this.ws.emit('message', { tag: 'TxValid', transactionId: txId }), TX_VALID_MS);
        setTimeout(() => this.ws.emit('message', { tag: 'SnapshotConfirmed', snapshot: { number: 1, confirmed: [{ txId }] } }), SNAPSHOT_MS);
        if (name) {
            setTimeout(() => {
                if (this.trpFrozen) return;
                this.trpBallotRef = `${txId}#1`;
                this.voterRefs.set(name, `${txId}#0`);
            }, SNAPSHOT_MS + TRP_LAG_MS);
        }
    }

    private invalid(txId: string, reason: string) {
        setTimeout(() => this.ws.emit('message', { tag: 'TxInvalid', transaction: { txId }, validationError: { reason } }), TX_VALID_MS);
    }
}

vi.mock('@lerna-labs/hydra-sdk', async (orig) => ({
    ...(await orig<typeof import('@lerna-labs/hydra-sdk')>()),
    getAdmin: async () => ({ addresses: { enterpriseAddressBech32: ADMIN }, signTx: async (t: string) => t }),
    createIpfsClient: () => ({ pinJson: async () => ({ cid: 'QmTest' }) }),
    verifySignature: () => ({ isValid: true, validates: true, addressMatches: true, messageMatches: true }),
    HydraMonitor: class {
        headInfo = null;
        get ws() { return hoisted.head.ws; }
    },
}));

vi.mock('../src/routes/lifecycle.js', () => ({
    getCachedBallot: () => null,
    getCachedBallotIdentity: () => ({ ballotPolicy: BALLOT_POLICY, ballotToken: BALLOT_TOKEN }),
    getDepositStatus: () => 'READY',
}));

vi.mock('../src/trp-client.js', async () => {
    const { buildVoteAndRegisterTx, buildRegisterVoterTx, buildCastVoteTx } = await import('../src/tx-builder.js');
    const ref = (s: string) => ({ txHash: s.split('#')[0], outputIndex: Number(s.split('#')[1]) });
    const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
    const base = (a: any) => ({
        adminAddress: ADMIN,
        tokenPolicy: hex(a.tokenPolicy),
        userId: hex(a.userId),
    });
    const gas = (a: any) => ({
        tokenScript: hex(a.mintingScript),
        inputRef: ref(hoisted.head.trpBallotRef),
        inputValue: [
            { unit: 'lovelace', quantity: '3000000' },
            { unit: BALLOT_POLICY + BALLOT_TOKEN, quantity: '1' },
        ],
        inputDatum: null,
    });
    const vote = (a: any) => ({ merkleRoot: hex(a.merkleRoot), voteHash: hex(a.voteHash), ipfsCid: 'QmTest' });
    return {
        TRPClientLogged: class {
            async voteAndRegisterTx(a: any) {
                if (hoisted.head.trpHangsFor.has(hex(a.userId))) return new Promise(() => {});
                return { tx: buildVoteAndRegisterTx({ ...base(a), ...gas(a), ...vote(a) }) };
            }
            async registerVoterTx(a: any) {
                return { tx: buildRegisterVoterTx({ ...base(a), ...gas(a) }) };
            }
            async castVoteTx(a: any) {
                const head = hoisted.head;
                head.maxResolvingCast = Math.max(head.maxResolvingCast, ++head.resolving);
                await new Promise((r) => setTimeout(r, 20));
                head.resolving--;
                return {
                    tx: buildCastVoteTx({
                        ...base(a), ...vote(a), version: a.version,
                        inputRef: ref(head.voterRefs.get(hex(a.userId))),
                        inputValue: [
                            { unit: 'lovelace', quantity: '0' },
                            { unit: hex(a.tokenPolicy) + hex(a.userId), quantity: '1' },
                        ],
                    }),
                };
            }
        },
    };
});

import { deserializeTx } from '@meshsdk/core-cst';
import { enqueueAndWait, txQueue, voterIdToTokenName } from '../src/helpers.js';
import { buildPrimeSnapshotTx } from '../src/tx-builder.js';
import { QueueWorker } from '../src/queue-worker.js';
import router from '../src/routes/voting.js';

let seed = 0;
/** A voter id no other test has used. */
function newVoter(): string {
    seed++;
    const bytes = Buffer.concat([Buffer.from([0x22]), Buffer.alloc(27, 7), Buffer.from([seed])]);
    return bech32.encode('drep', bech32.toWords(bytes));
}

async function post(path: '/vote' | '/register', body: any): Promise<{ status: number; body: any }> {
    const layer = (router as any).stack.find((l: any) => l.route?.path === path);
    const out = { status: 0, body: null as any };
    const res: any = { status: (s: number) => { out.status = s; return res; }, json: (b: any) => { out.body = b; return res; } };
    await layer.route.stack[0].handle({ body }, res);
    return out;
}

const vote = (voterId: string, nonce?: number) => post('/vote', {
    voterId, nonce, ballotId: 'ballot', votes: [{ questionId: 'q1', selection: [1] }],
    signature: { coseSign1Hex: 'aa', coseKeyHex: 'bb' },
});

const realSetTimeout = setTimeout;

/** Run faked time forward in steps, letting real disk writes finish between them. */
async function advance(ms: number, step = 50) {
    for (let t = 0; t < ms; t += step) {
        await vi.advanceTimersByTimeAsync(step);
        await new Promise((r) => realSetTimeout(r, 3));
    }
}

let worker: QueueWorker;

beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    hoisted.head = new FakeHead();
    await txQueue.clear();
    worker = new QueueWorker(txQueue, { ws: hoisted.head.ws, headInfo: null } as any);
    worker.start();
    return async () => {
        // Let the last tx reach a snapshot, so the lock is free for the next test.
        if (vi.isFakeTimers()) await advance(11_000, 1_000);
        else await vi.waitFor(() => expect(txQueue.isDrained()).toBe(true));
        worker.stop();
        txQueue.removeAllListeners('enqueued');
        vi.useRealTimers();
        vi.restoreAllMocks();
    };
});

afterAll(async () => {
    await fs.rm(hoisted.stagingDir, { recursive: true, force: true });
});

describe('concurrent first votes', () => {
    it('all succeed, each minting one voter token', async () => {
        const voters = Array.from({ length: 12 }, newVoter);
        const results = await Promise.all(voters.map((v) => vote(v)));

        expect(results.map((r) => r.body.message ?? 'ok')).toEqual(voters.map(() => 'ok'));
        expect(results.every((r) => r.status === 200 && r.body.data.registered)).toBe(true);
        expect([...hoisted.head.minted].sort()).toEqual(voters.map(voterIdToTokenName).sort());
    });

    it('a rejected one fails alone', async () => {
        const [a, bad, c] = [newVoter(), newVoter(), newVoter()];
        hoisted.head.behaviour.set(voterIdToTokenName(bad), 'reject');

        const results = await Promise.all([a, bad, c].map((v) => vote(v)));
        expect(results.map((r) => r.status)).toEqual([200, 400, 200]);
    });

    it('one the head never answers releases the next within the bound', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const [stuck, next] = [newVoter(), newVoter()];
        hoisted.head.behaviour.set(voterIdToTokenName(stuck), 'swallow');

        const stuckVote = vote(stuck);
        await advance(100);
        let done: any = null;
        void vote(next).then((r) => { done = r; });
        await advance(5_000);
        expect(done).toBeNull();
        await advance(6_000);
        expect(done?.status).toBe(200);

        await advance(120_000, 1_000);
        expect((await stuckVote).status).toBe(400);
    });

    it('a resolve that hangs releases the next within the bound and submits nothing', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const [hung, next] = [newVoter(), newVoter()];
        hoisted.head.trpHangsFor.add(voterIdToTokenName(hung));

        const both = Promise.all([vote(hung), vote(next)]);
        await advance(6_000);
        expect((await both).map((r) => r.status)).toEqual([503, 200]);
        expect(hoisted.head.accepted).toBe(1);
    });
});

describe('waits that run out', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });

    it('answers 503 after 20 seconds in line, then serves later votes', async () => {
        const hung = Array.from({ length: 5 }, newVoter);
        hung.forEach((v) => hoisted.head.trpHangsFor.add(voterIdToTokenName(v)));
        // Each hung resolve holds the turn for 5 seconds. The fifth joins later, so its
        // own limit has not passed when its turn comes at 20 seconds.
        const votes = hung.slice(0, 4).map((v) => vote(v));
        await advance(100);
        votes.push(vote(hung[4]));
        await advance(100);

        const late = vote(newVoter());
        await advance(26_000, 250);
        const result = await late;
        expect(result.status).toBe(503);
        expect(result.body.message).toMatch(/waiting/);
        await Promise.all(votes);
        expect(hoisted.head.accepted).toBe(0);

        const next = vote(newVoter());
        await advance(500);
        expect((await next).status).toBe(200);
    });

    it('answers 503 when the resolver stays behind the head', async () => {
        hoisted.head.trpFrozen = true;
        const results = Promise.all([vote(newVoter()), vote(newVoter())]);
        await advance(3_000);
        const [first, second] = await results;
        expect(first.status).toBe(200);
        expect(second.status).toBe(503);
        expect(second.body.message).toMatch(/behind the head/);
        expect(hoisted.head.accepted).toBe(1);
    });
});

describe('a finalize queued behind an unanswered first vote', () => {
    const finalizeState = () => txQueue.get('finalize:test')?.state;

    async function queueFinalizeBehindStuckVote() {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const stuck = newVoter();
        hoisted.head.behaviour.set(voterIdToTokenName(stuck), 'swallow');
        void vote(stuck);
        await advance(1_000);

        const [txHash, outputIndex] = hoisted.head.trpBallotRef.split('#');
        const cbor = buildPrimeSnapshotTx({
            address: ADMIN,
            inputRef: { txHash, outputIndex: Number(outputIndex) },
            inputValue: [{ unit: 'lovelace', quantity: '3000000' }],
            inlineDatumCborHex: null,
        });
        void enqueueAndWait({ id: 'finalize:test', type: 'finalize', unsignedCborHex: cbor, signedCborHex: cbor }).catch(() => {});
        await advance(200);
    }

    it('is sent when the hold expires, without polling in between', async () => {
        await queueFinalizeBehindStuckVote();
        const dispatch = vi.spyOn(worker as any, 'dispatch');
        await advance(8_000);
        expect(finalizeState()).toBe('BUILT');
        expect(dispatch).not.toHaveBeenCalled();
        await advance(2_000);
        expect(finalizeState()).toBe('APPLIED');
    });

    it('leaves no timer behind when the worker stops', async () => {
        await queueFinalizeBehindStuckVote();
        const timers = vi.getTimerCount();
        worker.stop();
        expect(vi.getTimerCount()).toBe(timers - 1);
        await advance(11_000, 1_000);
        expect(finalizeState()).toBe('BUILT');
    });
});

describe('the same voter', () => {
    it('double-clicking a first vote mints one token and refuses the repeat', async () => {
        const voter = newVoter();
        const results = await Promise.all([vote(voter, 1), vote(voter, 1), vote(newVoter(), 1)]);
        expect(results.map((r) => r.status)).toEqual([200, 409, 200]);
        expect(hoisted.head.minted).toHaveLength(2);
    });

    it('double-clicking /register mints one token and refuses the repeat', async () => {
        const voterId = newVoter();
        const results = await Promise.all([post('/register', { voterId }), post('/register', { voterId })]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(hoisted.head.minted).toHaveLength(1);
    });
});

it('updates from registered voters still resolve in parallel', async () => {
    const voters = Array.from({ length: 4 }, newVoter);
    await Promise.all(voters.map((v) => vote(v)));
    await vi.waitFor(() => expect(hoisted.head.voterRefs.size).toBe(4));

    const results = await Promise.all(voters.map((v) => vote(v, 2)));
    expect(results.map((r) => r.body.message ?? 'ok')).toEqual(voters.map(() => 'ok'));
    expect(hoisted.head.maxResolvingCast).toBe(4);
});
