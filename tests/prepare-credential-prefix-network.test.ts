/**
 * The stake prefix check runs at POST /prepare and /prepare/update only. Ballots already pinned with the
 * other prefix must keep loading at /start and on rehydrate, which share
 * validateBallotDefinition.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { validateBallotDefinition, validateCredentialPrefixForNetwork } from '../src/ballot-validation.js';
import type { BallotDefinition } from '../src/types.js';

function ballot(acceptedCredentials: string[]): BallotDefinition {
    return {
        questions: [{ questionId: 'q1', method: 'single-choice', options: [{ label: 'A', value: 0 }, { label: 'B', value: 1 }] }],
        roleWeighting: { stake: 'CredentialBased' },
        ekklesia: { acceptedCredentials },
    } as unknown as BallotDefinition;
}

async function prepare(network: string, accepted: string[], path = '/prepare') {
    vi.resetModules();
    process.env.HYDRA_NETWORK = network;
    const { default: router } = await import('../src/routes/ballot.js');
    const layer = (router as any).stack.find((l: any) => l.route?.path === path && l.route.methods.post);
    const res: any = { status(c: number) { this.statusCode = c; return this; }, json(b: any) { this.body = b; return this; } };
    await layer.route.stack[0].handle({ body: { namespace: 'vote.test', ballot: ballot(accepted), definitionUtxo: { txHash: 'a'.repeat(64), outputIndex: 0 }, instanceUtxo: { txHash: 'b'.repeat(64), outputIndex: 1 } } }, res);
    return res;
}

describe('stake prefix against the network', () => {
    afterEach(() => { delete process.env.HYDRA_NETWORK; });

    it('refuses stake on network 0 and names the prefix and network', () => {
        const err = validateCredentialPrefixForNetwork(ballot(['drep', 'stake']), 0);
        expect(err).toContain('"stake"');
        expect(err).toContain('HYDRA_NETWORK=0');
    });

    it('refuses stake_test on network 1', () => {
        const err = validateCredentialPrefixForNetwork(ballot(['stake_test']), 1);
        expect(err).toContain('"stake_test"');
        expect(err).toContain('HYDRA_NETWORK=1');
    });

    it('accepts the matching prefix and ballots with no stake prefix', () => {
        expect(validateCredentialPrefixForNetwork(ballot(['stake_test', 'drep', 'pool']), 0)).toBeNull();
        expect(validateCredentialPrefixForNetwork(ballot(['stake', 'drep', 'pool']), 1)).toBeNull();
        expect(validateCredentialPrefixForNetwork(ballot(['drep']), 0)).toBeNull();
    });

    it('POST /prepare answers 400 INVALID_INPUT for stake on network 0', async () => {
        const res = await prepare('0', ['stake']);
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: 'INVALID_INPUT' });
        expect(res.body.message).toContain('stake');
        expect(res.body.message).toContain('HYDRA_NETWORK=0');
    });

    it('POST /prepare answers 400 INVALID_INPUT for stake_test on network 1', async () => {
        const res = await prepare('1', ['stake_test']);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toContain('stake_test');
        expect(res.body.message).toContain('HYDRA_NETWORK=1');
    });

    it.each([['0', 'stake'], ['1', 'stake_test']])('POST /prepare/update answers 400 INVALID_INPUT on network %s for %s', async (network, hrp) => {
        const res = await prepare(network, [hrp], '/prepare/update');
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: 'INVALID_INPUT' });
        expect(res.body.message).toContain(`HYDRA_NETWORK=${network}`);
    });
});

describe('already-pinned ballots keep loading', () => {
    afterEach(() => { delete process.env.HYDRA_NETWORK; });

    it.each([['0', ['stake']], ['1', ['stake_test']]])(
        'shared validation (/start, rehydrate) accepts the mismatched prefix on network %s',
        (network, accepted) => {
            process.env.HYDRA_NETWORK = network;
            expect(validateBallotDefinition(ballot(accepted as string[]))).toBeNull();
        },
    );
});
