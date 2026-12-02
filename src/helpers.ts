import { getAdmin, createIpfsClient, createDiskCache, HydraMonitor } from '@lerna-labs/hydra-sdk';
import type { IpfsClient, DiskCache } from '@lerna-labs/hydra-sdk';
import { MeshWallet } from '@meshsdk/core';
import { deserializeTx } from '@meshsdk/core-cst';
import { TRPClientLogged as Client } from './trp-client.js';
import { bech32 } from 'bech32';
import { blake2b } from 'blakejs';
import { ROLE_TOKEN_TAG } from './types.js';
import type { VoteCacheEntry, VoteHistoryEntry } from './types.js';
import { TxQueue } from './tx-queue.js';
import type { TxType } from './tx-queue.js';
import { QueueWorker } from './queue-worker.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';

export const TRP_URL = process.env.TRP_URL as string;
export const HYDRA_NETWORK = parseInt(process.env.HYDRA_NETWORK || '0', 10);
export const CLOSE_TOKEN = process.env.CLOSE_TOKEN || 'shutitdown';
export const IPFS_API_URL = process.env.IPFS_API_URL || 'http://localhost:5001';
export const IPFS_STAGING_DIR = process.env.IPFS_STAGING_DIR || '/ipfs-staging';
export const VERBOSE = process.env.VERBOSE === '1' || process.env.VERBOSE === 'true';

/**
 * Cap on how many TRP resolve calls run concurrently during bulk settlement
 * (the burn fan-out). Resolving one countVoteTx per voter all at once
 * overwhelms the TRP gateway (HTTP 429) and its backing Hydra UTxO lookups
 * ("input not resolved: voter_token"). The queue worker's in-flight throttle
 * only governs dispatch, not this resolve phase, so it is bounded here.
 */
export const TRP_RESOLVE_CONCURRENCY = Math.max(
    1,
    parseInt(process.env.TRP_RESOLVE_CONCURRENCY || '12', 10),
);

// ---------------------------------------------------------------------------
// Hydra v2 (ADR-33) head-open + deposit timing
// ---------------------------------------------------------------------------
//
// Under Hydra v2 a head opens with an EMPTY UTxO set; the (601) ballot token
// is added afterwards as a signed deposit/increment that the node only pulls
// into the head once it has matured for `--deposit-period`. `/start` kicks the
// deposit off in the background and returns immediately (202); the background
// task waits for `CommitFinalized` and then confirms the (601) is actually
// spendable in the head's confirmed ledger before flipping the ballot READY.
// The finalize wait is sized from the node's live `deposit-period` plus a
// buffer for L1 deposit-observation latency, so it must exceed
// `deposit-period` + that latency for the target network:
//
//   preprod (deposit-period 120s):  defaults below are ample
//   mainnet (deposit-period 3600s): the derived wait scales automatically;
//                                   raise DEPOSIT_FINALIZE_TIMEOUT_OVERRIDE_MS
//                                   only if the measured L1 latency demands it
//
/** How long `/start` waits for the head to reach Open after sending Init. */
export const HEAD_OPEN_TIMEOUT_MS = parseInt(process.env.HEAD_OPEN_TIMEOUT_MS || '180000', 10);
/**
 * Slack added after the head's contestation deadline before the close wait
 * gives up on FINAL. Covers hydra-node noticing the deadline late (chain-time
 * lag behind the L1 provider) and the Fanout transaction landing.
 */
export const CLOSE_FINAL_BUFFER_MS = parseInt(process.env.CLOSE_FINAL_BUFFER_MS || '600000', 10);
/** How long a Close sent from OPEN may take to produce HeadIsClosed. */
const CLOSE_CONFIRM_TIMEOUT_MS = 300_000;
/**
 * Fallback per-attempt wait for a deposit to reach CommitFinalized, used only
 * when the node's live `deposit-period` is not yet known. Normally the timeout
 * is derived dynamically as `deposit-period + DEPOSIT_FINALIZE_BUFFER_MS`.
 *
 * Defaults to the mainnet `deposit-period` (3600s / 1h) so a node that hasn't
 * reported its period yet is assumed to be on the slowest realistic setting —
 * erring toward a longer wait, never a premature FAILED. When the period IS
 * known (the common case) the derived path scales the wait to the live value.
 */
export const DEPOSIT_FINALIZE_TIMEOUT_MS = parseInt(process.env.DEPOSIT_FINALIZE_TIMEOUT_MS || '3600000', 10);
/**
 * Explicit operator override for the finalize wait. When > 0 it wins over the
 * derived `deposit-period + buffer` path — an interim escape hatch for setups
 * whose true L1 deposit-observation latency exceeds the derived budget (see the
 * measured ~5 min latency on Dolos-backed preprod). `0` (default) = disabled.
 */
export const DEPOSIT_FINALIZE_TIMEOUT_OVERRIDE_MS = parseInt(process.env.DEPOSIT_FINALIZE_TIMEOUT_OVERRIDE_MS || '0', 10);
/** Buffer added to the node's deposit-period for L1 confirmation when sizing the finalize wait. */
export const DEPOSIT_FINALIZE_BUFFER_MS = parseInt(process.env.DEPOSIT_FINALIZE_BUFFER_MS || '180000', 10);
/**
 * After `CommitFinalized`, how long to poll the CONFIRMED snapshot for the
 * (601) to become spendable before declaring the deposit FAILED. CommitFinalized
 * is necessary but not sufficient — the increment may lag into the confirmed
 * ledger, and READY must mean "a /vote will resolve its gas input".
 */
export const DEPOSIT_CONFIRM_TIMEOUT_MS = parseInt(process.env.DEPOSIT_CONFIRM_TIMEOUT_MS || '180000', 10);
/** Poll interval while confirming the (601) is spendable in the confirmed ledger. */
export const DEPOSIT_CONFIRM_POLL_INTERVAL_MS = parseInt(process.env.DEPOSIT_CONFIRM_POLL_INTERVAL_MS || '5000', 10);
/** Re-draft attempts on a transient stale-input L1 submit error. */
export const DEPOSIT_SUBMIT_RETRIES = parseInt(process.env.DEPOSIT_SUBMIT_RETRIES || '3', 10);
/** Delay before re-drafting a deposit (lets the node re-sync its chain view). */
export const DEPOSIT_SUBMIT_RETRY_DELAY_MS = parseInt(process.env.DEPOSIT_SUBMIT_RETRY_DELAY_MS || '8000', 10);

/** Log only when VERBOSE mode is enabled. Errors always log regardless. */
export function debug(...args: unknown[]): void {
    if (VERBOSE) console.log(...args);
}

// ---------------------------------------------------------------------------
// Hydra Monitor (singleton)
// ---------------------------------------------------------------------------

export const hydraMonitor = new HydraMonitor({
    wsUrl: process.env.HYDRA_WS_URL as string,
    reconnect: { enabled: true, maxAttempts: Infinity },
    eventBufferSize: 200,
});

/** Get the on-chain Hydra head ID from the monitor's Greetings. */
export function getHeadId(): string | null {
    return hydraMonitor.headInfo?.headId ?? null;
}

// ---------------------------------------------------------------------------
// Tx hash helper (blake2b-256 of the tx body — invariant across signing)
// ---------------------------------------------------------------------------

/**
 * Compute the Cardano transaction hash from unsigned or signed CBOR.
 * The tx hash is blake2b-256 of the tx body, which doesn't change after signing.
 */
function computeTxHash(cborHex: string): string {
    return deserializeTx(cborHex).body().hash();
}

// ---------------------------------------------------------------------------
// IPFS Client (singleton)
// ---------------------------------------------------------------------------

export const ipfs: IpfsClient = createIpfsClient({ apiUrl: IPFS_API_URL });

// ---------------------------------------------------------------------------
// Disk-backed Vote Cache (singleton)
// ---------------------------------------------------------------------------

export const voteCache: DiskCache<VoteCacheEntry> = createDiskCache<VoteCacheEntry>(
    {
        stagingDir: IPFS_STAGING_DIR,
        documentsSubdir: 'votes',
        latestSubdir: 'latest',
    },
    (entry) => entry.voterId,
);

// ---------------------------------------------------------------------------
// Transaction Queue (singleton) + Queue Worker
// ---------------------------------------------------------------------------

export const txQueue = new TxQueue(IPFS_STAGING_DIR);

/**
 * Background dispatcher for the WAL. Submits BUILT entries to the head via
 * WebSocket, listens for TxValid/TxInvalid/SnapshotConfirmed, and enforces
 * ordering rules (per-voter sequencing + ballot-token contention).
 *
 * Started in `index.ts` after `hydraMonitor.start()` succeeds.
 */
export const queueWorker = new QueueWorker(txQueue, hydraMonitor);

// ---------------------------------------------------------------------------
// enqueueAndWait — single-call: sign + WAL enqueue + await TxValid
// ---------------------------------------------------------------------------

export interface EnqueueArgs {
    /** Stable, idempotent ID — `voterId:nonce` for votes, `burn:tokenName` for burns. */
    id: string;
    type: TxType;
    /** Unsigned CBOR (from TRP resolve) — used to compute the tx hash before signing. */
    unsignedCborHex: string;
    /** Signed CBOR (admin signature applied) — what the worker submits to the head. */
    signedCborHex: string;
    /** Optional voter ID for per-voter ordering enforcement in the worker. */
    voterId?: string;
    /** Per-entry timeout (default 120s). */
    timeoutMs?: number;
}

/**
 * Enqueue a signed transaction to the WAL and wait for the queue worker to
 * report TxValid. The tx hash is computed from the **unsigned** CBOR — it
 * is invariant across signing because it's blake2b-256 of the tx body only.
 */
export async function enqueueAndWait(args: EnqueueArgs): Promise<{ txHash: string }> {
    const txHash = computeTxHash(args.unsignedCborHex);

    await txQueue.enqueue({
        id: args.id,
        type: args.type,
        state: 'BUILT',
        txHash,
        signedCborHex: args.signedCborHex,
        voterId: args.voterId,
        attempts: 0,
    });

    return txQueue.waitForAcceptance(args.id, args.timeoutMs);
}

/** Re-export computeTxHash for callers that need the hash before enqueue. */
export { computeTxHash };

/** Recursively convert BigInt values to strings for JSON serialization. */
export function sanitizeBigInts(obj: any): any {
    if (typeof obj === 'bigint') {
        return obj.toString();
    } else if (Array.isArray(obj)) {
        return obj.map(sanitizeBigInts);
    } else if (obj && typeof obj === 'object') {
        const newObj: any = {};
        for (const key of Object.keys(obj)) {
            newObj[key] = sanitizeBigInts(obj[key]);
        }
        return newObj;
    } else {
        return obj;
    }
}

/**
 * Drop-in replacement for `Promise.allSettled(items.map(fn))` that caps the
 * number of `fn` invocations in flight at `limit`. Results preserve input
 * order so callers can index back into `items` for per-item error reporting.
 *
 * Used to throttle the TRP resolve fan-out during settlement — see
 * {@link TRP_RESOLVE_CONCURRENCY}.
 */
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
    const results: PromiseSettledResult<R>[] = new Array(items.length);
    let next = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));
    const workers = Array.from({ length: workerCount }, async () => {
        for (let i = next++; i < items.length; i = next++) {
            try {
                results[i] = { status: 'fulfilled', value: await fn(items[i], i) };
            } catch (reason) {
                results[i] = { status: 'rejected', reason };
            }
        }
    });
    await Promise.all(workers);
    return results;
}

/**
 * Parse a bech32 voter ID into the credential prefix byte and 28-byte hash
 * used as the voter token asset name (29 bytes total).
 *
 * The bech32 HRP (e.g., "drep", "stake", "pool") determines the prefix byte.
 * The decoded data is hashed with blake2b-224 to produce a fixed 28-byte identifier.
 *
 * @returns 58-char hex string (1-byte prefix + 28-byte hash)
 */
export function voterIdToTokenName(voterId: string): string {
    if (!voterId) {
        throw new Error('Invalid voter ID');
    }

    const decoded = bech32.decode(voterId);
    const hrp = decoded.prefix;

    // A calidus key is a signing witness, not a voter identity. Minting a token
    // for `calidus1...` would give an SPO a second voter token alongside their
    // pool token (a double vote). SPOs vote as the pool with a calidusDeclaration.
    if (hrp === 'calidus') {
        throw new Error(
            'Calidus keys are signing witnesses, not voter identities — submit voterId as the pool (pool1...) with a calidusDeclaration in the signature.',
        );
    }

    const prefixByte = ROLE_TOKEN_TAG[hrp];
    if (prefixByte === undefined) {
        const allowed = Object.keys(ROLE_TOKEN_TAG).join(', ');
        throw new Error(`Unrecognized bech32 prefix: "${hrp}" — voter IDs must use one of: ${allowed}`);
    }

    const bytes = bech32.fromWords(decoded.words);

    // blake2b-224: proper 28-byte output (standard Cardano key hash derivation)
    const hashBytes = blake2b(Buffer.from(bytes), undefined, 28);
    const hashHex = Buffer.from(hashBytes).toString('hex');

    const prefixHex = prefixByte.toString(16).padStart(2, '0');
    return (prefixHex + hashHex).toLowerCase();
}

/**
 * Extract the bech32 HRP from a voter ID.
 * Used to store the credential type in cache entries.
 */
export function voterIdHrp(voterId: string): string {
    const decoded = bech32.decode(voterId);
    return decoded.prefix;
}

/**
 * Extract the 28-byte credential hash from a script-capable voter ID, for
 * matching against a native-script hash (`resolveNativeScriptHash`).
 *
 * Only script-based credentials can be satisfied by a native script:
 *   - drep   — CIP-129 governance credential, 1-byte kind prefix + 28-byte hash.
 *              `0x22` = key hash, `0x23` = script hash. Only `0x23` is a script.
 *   - stake  — CIP-19 reward address, 1-byte header + 28-byte hash. The header's
 *     /stake_test high nibble is the address type: `0xe?` = key hash, `0xf?` = script hash.
 *              Only `0xf?` is a script.
 *
 * pool IDs are a raw 28-byte hash with no header byte and are never script-based
 * (an SPO signs with its cold key), so they have no entry here. `calidus` is a
 * signing witness, not a voter identity (F-001), and likewise never appears.
 *
 * Returns the 28-byte hash as lowercase hex, or null if `bytes` is not a
 * recognized *script* credential for `hrp` (caller should reject — a native
 * script cannot stand in for a key credential).
 */
export function extractScriptCredentialHash(hrp: string, bytes: Uint8Array | number[]): string | null {
    // Every script credential here is a 1-byte header + 28-byte blake2b-224 hash.
    if (bytes.length !== 29) return null;

    const header = bytes[0];
    const isScript =
        (hrp === 'drep' && header === 0x23) ||
        ((hrp === 'stake' || hrp === 'stake_test') && (header >> 4) === 0xf);

    if (!isScript) return null;
    return Buffer.from(Array.from(bytes).slice(1)).toString('hex');
}

export type InitializePayload = {
    admin_wallet?: MeshWallet;
    address?: string;
    scriptCbor?: string;
    client?: Client;
};

// Singleton cache for admin wallet + TRP client.
// Avoids re-deriving the wallet key and re-constructing the client on every request.
let _cachedPayload: InitializePayload | null = null;

/** Set up admin wallet and TRP client. Cached after first successful call. */
export async function initialize(): Promise<InitializePayload> {
    if (_cachedPayload) return _cachedPayload;

    let admin_wallet: MeshWallet;
    try {
        admin_wallet = await getAdmin();
    } catch (error: any) {
        console.error(`Failed to initialize...`, error);
        return {};
    }

    const client = new Client({
        endpoint: TRP_URL as string,
    });

    _cachedPayload = { admin_wallet, client };
    return _cachedPayload;
}

// ---------------------------------------------------------------------------
// Vote History — append-only chain per voter
// ---------------------------------------------------------------------------

const HISTORY_DIR = path.join(IPFS_STAGING_DIR, 'history');

/** Absolute HISTORY_DIR with a trailing separator, so a prefix match requires landing inside the directory rather than merely sharing its name. */
const HISTORY_ROOT = path.resolve(HISTORY_DIR) + path.sep;

/**
 * Voter IDs reach `appendVoteHistory`/`getVoteHistory` from `req.body` (POST
 * /vote) and `req.params` (GET /audit/vote/:voterId) and are used verbatim
 * to build a filename below. `bech32.decode` (used elsewhere for
 * `voterIdToTokenName`/`voterIdHrp`) is not a sufficient guard here on its
 * own: its charset check on the HRP accepts any printable ASCII character in
 * the 33-126 range, which includes "." and "/", and its checksum is computed
 * over whatever prefix is supplied rather than restricting which prefixes
 * are legal — so a string with a hostile HRP and a correctly computed
 * checksum still passes `bech32.decode()` cleanly.
 *
 * This pattern additionally anchors the HRP to `ROLE_TOKEN_TAG`'s keys — the
 * exact set of roles this system ever mints a voter token for — and
 * restricts the data part to bech32's own 32-character alphabet. Every
 * character either half of the pattern allows is a plain ASCII letter,
 * digit, or the single `1` separator — none of them can form a directory
 * traversal sequence, an absolute-path prefix, or a null byte.
 *
 * Deliberately excludes `calidus`: it decodes as a well-formed bech32
 * identifier, but `voterIdToTokenName` refuses it (a calidus key is a
 * signing witness, not a voter identity — minting it a voter token would
 * give an SPO a second vote alongside their pool token). Deriving the
 * alternation from `ROLE_TOKEN_TAG` keeps this pattern in lockstep with that
 * rule instead of maintaining a second, separately-written role list that
 * could drift from it.
 *
 * The alternation is sorted longest-first so `stake_test1...` matches on the
 * first attempt rather than relying on backtracking past `stake`.
 */
const VOTER_ID_HRPS = Object.keys(ROLE_TOKEN_TAG).sort((a, b) => b.length - a.length);
const VOTER_ID_PATTERN = new RegExp(
    `^(?:${VOTER_ID_HRPS.join('|')})1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{6,90}$`,
);

/** True if `voterId` is a well-formed, known-role bech32 voter identifier. */
export function isValidVoterId(voterId: unknown): voterId is string {
    return typeof voterId === 'string' && VOTER_ID_PATTERN.test(voterId);
}

/** Ensure the history directory exists. */
async function ensureHistoryDir(): Promise<void> {
    await fs.mkdir(HISTORY_DIR, { recursive: true });
}

/** Append a history entry for a voter. */
export async function appendVoteHistory(voterId: string, entry: VoteHistoryEntry): Promise<void> {
    // Reject outright rather than stripping to something path-safe — a
    // rewritten value would silently point the write at a different voter's
    // (or no voter's) history file with no way for the caller to tell.
    if (!isValidVoterId(voterId)) {
        throw new Error(`Invalid voter ID: "${voterId}" is not a recognized bech32 voter identifier`);
    }
    await ensureHistoryDir();
    // Resolve and confirm containment inside HISTORY_DIR before either filesystem call below.
    const filePath = path.resolve(HISTORY_DIR, `${voterId}.json`);
    if (!filePath.startsWith(HISTORY_ROOT)) {
        throw new Error(`Invalid voter ID: "${voterId}" resolves outside the vote history directory`);
    }
    let history: VoteHistoryEntry[] = [];
    try {
        const raw = await fs.readFile(filePath, 'utf-8');
        history = JSON.parse(raw);
    } catch {
        // File doesn't exist yet — start fresh
    }
    history.push(entry);
    await fs.writeFile(filePath, JSON.stringify(history, null, 2));
}

/** Read the full vote history chain for a voter. */
export async function getVoteHistory(voterId: string): Promise<VoteHistoryEntry[]> {
    // Same rejection as appendVoteHistory, but fails soft: every caller here
    // already reached this point through a vote-cache lookup or a validated
    // registration, so a value that fails this check has no history to
    // return, and this route (GET /audit/vote/:voterId) has no surrounding
    // try/catch to turn a thrown error into a response.
    if (!isValidVoterId(voterId)) {
        return [];
    }
    const filePath = path.resolve(HISTORY_DIR, `${voterId}.json`);
    if (!filePath.startsWith(HISTORY_ROOT)) {
        return [];
    }
    try {
        const raw = await fs.readFile(filePath, 'utf-8');
        return JSON.parse(raw);
    } catch {
        return [];
    }
}

// ---------------------------------------------------------------------------
// Standardized API Response Helpers
// ---------------------------------------------------------------------------

/** Error codes for machine-readable error identification. */
export type ErrorCode =
    | 'MISSING_FIELDS'
    | 'INVALID_INPUT'
    | 'INVALID_VOTE'
    | 'INVALID_VOTER_ID'
    | 'UNAUTHORIZED'
    | 'INELIGIBLE_VOTER'
    | 'SIGNATURE_INVALID'
    | 'CONFLICT'
    | 'NOT_FOUND'
    | 'WALLET_INIT_FAILED'
    | 'CLIENT_INIT_FAILED'
    | 'IPFS_UNAVAILABLE'
    | 'HYDRA_UNREACHABLE'
    | 'NO_BALLOT_CACHED'
    | 'CLOSE_TOKEN_INVALID'
    | 'RATE_LIMITED'
    | 'INTERNAL_ERROR';

/** Send a standardized success response. */
export function success(res: Response, data: Record<string, any>, statusCode = 200) {
    return res.status(statusCode).json({ status: 'SUCCESS', data });
}

/** Send a standardized error response with machine-readable code. */
export function error(res: Response, code: ErrorCode, message: string, statusCode: number) {
    return res.status(statusCode).json({ status: 'ERROR', code, message });
}

// ---------------------------------------------------------------------------
// Ballot Modification Guardrail
// ---------------------------------------------------------------------------

/**
 * Head states that block ballot modification (update or cancel). When the
 * head is in any of these states the (601) token is either already committed,
 * in-flight, or has left the middleware's control — the ballot must not be
 * mutated under us.
 *
 * `Unknown`, `Idle`, and `Final` are considered safe: pre-init or fully
 * settled. Anything else is active. (Hydra v2 / ADR-33 dropped the
 * `INITIALIZING` state — heads transition Idle → Open directly.)
 */
const ACTIVE_HEAD_STATES = new Set([
    'OPEN',
    'CLOSED',
    'FANOUT_POSSIBLE',
]);

export interface ModifyCheckArgs {
    /** Absolute slot at which the minting policy timelocks. */
    votingOpenSlot: number;
    /** Current tip slot (fetched by the caller from Blockfrost). */
    currentSlot: number;
    /** Safety buffer in slots before the timelock — reject if within this window. */
    bufferSlots?: number;
}

export type ModifyCheckResult =
    | { ok: true }
    | { ok: false; code: 'INVALID_INPUT' | 'CONFLICT'; message: string; statusCode: 400 | 409 };

/**
 * Shared precondition for /prepare/update and /prepare/cancel.
 * Checks head status and timelock headroom. UTxO existence must be verified
 * separately by the caller (it needs the Blockfrost fetcher already in scope).
 */
export function checkBallotModifiable(args: ModifyCheckArgs): ModifyCheckResult {
    const buffer = args.bufferSlots ?? 60;
    const status = hydraMonitor.headStatus;

    if (status && ACTIVE_HEAD_STATES.has(status)) {
        return {
            ok: false,
            code: 'CONFLICT',
            message: `Ballot cannot be modified: Hydra head is ${status}. Modifications are only allowed before /start.`,
            statusCode: 409,
        };
    }

    if (args.currentSlot >= args.votingOpenSlot - buffer) {
        return {
            ok: false,
            code: 'CONFLICT',
            message: `Ballot cannot be modified: current slot ${args.currentSlot} is at or past the minting policy timelock (${args.votingOpenSlot}, buffer ${buffer}).`,
            statusCode: 409,
        };
    }

    return { ok: true };
}

/**
 * Contestation deadline (epoch ms) from the most recent HeadIsClosed or
 * HeadIsContested message in the monitor's event buffer, or null if none.
 */
function latestContestationDeadlineMs(): number | null {
    const events = hydraMonitor.recentEvents;
    for (let i = events.length - 1; i >= 0; i--) {
        const m: any = events[i].message;
        if (m?.tag === 'HeadIsClosed' || m?.tag === 'HeadIsContested') {
            const t = Date.parse(m.contestationDeadline);
            if (!Number.isNaN(t)) return t;
        }
    }
    return null;
}

/**
 * Drive the shared HydraMonitor through the Close → FanoutPossible → Fanout
 * → Final lifecycle, starting from whatever the current status is.
 *
 * Idempotent: short-circuits on FINAL, picks up mid-sequence from CLOSED or
 * FANOUT_POSSIBLE. Safe to re-invoke after a transient error.
 *
 * Throws at once when the head is in a non-closeable state (IDLE / UNKNOWN).
 * A CommandFailed from Hydra for the Close or Fanout we send is recorded and
 * thrown only when the head reaches FINAL. Otherwise the error is the timeout
 * of whichever wait ran out (HeadIsClosed or FINAL).
 *
 * Replaces the per-route close ladder that used to live in /close,
 * /settle/close, and /settle's final step.
 *
 * @param label - Short identifier for debug logs (e.g. "settle/close").
 */
export async function driveHeadToFinal(label: string): Promise<void> {
    const currentStatus = hydraMonitor.headStatus;
    debug(`[${label}] Current status: ${currentStatus}`);

    if (currentStatus === 'FINAL') return;

    if (currentStatus !== 'OPEN'
        && currentStatus !== 'CLOSED'
        && currentStatus !== 'FANOUT_POSSIBLE') {
        const e = new Error(
            `Cannot close head: status is "${currentStatus}" — expected OPEN, CLOSED, FANOUT_POSSIBLE, or FINAL. ` +
            `The head must be fully open (post-/start) before it can be closed.`,
        ) as Error & { code?: string };
        e.code = 'HEAD_NOT_CLOSEABLE';
        throw e;
    }

    // Surface Hydra's CommandFailed rejections on Close/Fanout as a thrown
    // error so we don't silently wait out the full timeout on a rejected
    // command. Filter by clientInput.tag to ignore unrelated command
    // failures that might fire concurrently (e.g., from the tx worker).
    let commandFailure: Error | null = null;
    const onCommandFailed = (msg: any) => {
        const failedTag = msg?.clientInput?.tag;
        if (failedTag === 'Close' || failedTag === 'Fanout') {
            commandFailure = new Error(
                `Hydra rejected ${failedTag}: ${JSON.stringify(msg)}`,
            );
        }
    };
    hydraMonitor.on('error:command', onCommandFailed);

    try {
        if (currentStatus === 'OPEN') {
            const closed = hydraMonitor.waitForMessage('HeadIsClosed', CLOSE_CONFIRM_TIMEOUT_MS);
            closed.catch(() => {});
            hydraMonitor.ws.send({ tag: 'Close' });
            await closed;
        }

        // Keep the Fanout trigger armed for the whole wait to FINAL.
        const onStatus = (status: string) => {
            if (status === 'FANOUT_POSSIBLE') {
                debug(`[${label}] Fanout possible, sending Fanout…`);
                hydraMonitor.ws.send({ tag: 'Fanout' });
            }
        };
        hydraMonitor.on('status', onStatus);

        try {
            if (hydraMonitor.headStatus === 'FANOUT_POSSIBLE') onStatus('FANOUT_POSSIBLE');
            const deadlineMs = latestContestationDeadlineMs();
            const waitMs = Math.max(deadlineMs ?? 0, Date.now()) + CLOSE_FINAL_BUFFER_MS - Date.now();
            await hydraMonitor.waitForStatus('FINAL', waitMs);
        } finally {
            hydraMonitor.removeListener('status', onStatus);
        }

        if (commandFailure) throw commandFailure;
    } finally {
        hydraMonitor.removeListener('error:command', onCommandFailed);
    }
}
