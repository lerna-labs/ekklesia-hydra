/**
 * The cip179 request flag is refused at POST /prepare and /prepare/update. Absent or false is not refused.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

async function call(path: string, extra: Record<string, unknown>) {
    vi.resetModules();
    process.env.HYDRA_NETWORK = '0';
    const { default: router } = await import('../src/routes/ballot.js');
    const layer = (router as any).stack.find((l: any) => l.route?.path === path && l.route.methods.post);
    const res: any = { status(c: number) { this.statusCode = c; return this; }, json(b: any) { this.body = b; return this; } };
    const body = {
        namespace: 'vote.test',
        ballot: { questions: [] },
        definitionUtxo: { txHash: 'a'.repeat(64), outputIndex: 0 },
        instanceUtxo: { txHash: 'b'.repeat(64), outputIndex: 1 },
        ...extra,
    };
    await layer.route.stack[0].handle({ body }, res);
    return res;
}

describe('cip179 flag', () => {
    afterEach(() => { delete process.env.HYDRA_NETWORK; });

    it.each(['/prepare', '/prepare/update'])('%s refuses cip179: true with 400', async (path) => {
        const res = await call(path, { cip179: true });
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: 'INVALID_INPUT' });
        expect(res.body.message).toContain('CIP-179 metadata is not available');
    });

    it.each(['/prepare', '/prepare/update'])('%s does not refuse cip179: false or absent', async (path) => {
        for (const extra of [{ cip179: false }, {}]) {
            const res = await call(path, extra);
            expect(res.body.message ?? '').not.toContain('CIP-179 metadata is not available');
        }
    });
});
