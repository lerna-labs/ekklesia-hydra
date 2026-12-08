/**
 * Coverage for: the L1 ballot handlers accept BLOCKFROST_API_URL alone, with a
 * key, or BLOCKFROST_API_KEY alone, and refuse when neither is set, naming both
 * variables. POST /start refuses while BLOCKFROST_API_URL is set, because its
 * deposit goes through hydra-sdk's Wrangler, which does not read it, and needs
 * BLOCKFROST_API_KEY otherwise.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@lerna-labs/hydra-sdk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lerna-labs/hydra-sdk')>();
    return {
        ...actual,
        getAdmin: vi.fn(async () => { throw new Error('past the guard'); }),
        Wrangler: class { constructor() { throw new Error('past the guard'); } },
    };
});

import lifecycleRouter from '../src/routes/lifecycle.js';
import ballotRouter from '../src/routes/ballot.js';
import { hydraMonitor } from '../src/helpers.js';

function handlerOf(router: any, path: string): (req: any, res: any) => Promise<any> {
    const layer = router.stack.find((l: any) => l.route?.path === path && l.route.methods.post);
    if (!layer) throw new Error(`POST ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function makeRes() {
    return {
        statusCode: undefined as number | undefined,
        body: undefined as any,
        status(code: number) { this.statusCode = code; return this; },
        json(body: any) { this.body = body; return this; },
    };
}

const startBody = { utxos: [{ txHash: 'a'.repeat(64), outputIndex: 0 }] };
const cancelBody = {
    namespace: 'vote.ekklesia.test',
    votingWindowOpen: new Date().toISOString(),
    definitionUtxo: { txHash: 'a'.repeat(64), outputIndex: 0 },
    instanceUtxo: { txHash: 'b'.repeat(64), outputIndex: 1 },
};

const COMBINATIONS: Array<[string, Record<string, string>, boolean]> = [
    ['URL alone', { BLOCKFROST_API_URL: 'https://h.test/api/v0' }, true],
    ['URL and key', { BLOCKFROST_API_URL: 'https://h.test', BLOCKFROST_API_KEY: 'preprodKEY' }, true],
    ['key alone', { BLOCKFROST_API_KEY: 'preprodKEY' }, true],
    ['neither', {}, false],
];

describe('Blockfrost configuration guard', () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        for (const name of ['BLOCKFROST_API_KEY', 'BLOCKFROST_API_URL']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        vi.spyOn(hydraMonitor, 'headStatus', 'get').mockReturnValue('IDLE' as any);
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });

    for (const [label, env, accepted] of COMBINATIONS) {
        const check = (res: ReturnType<typeof makeRes>) => {
            if (accepted) {
                expect(res.body?.message ?? '').not.toContain('Missing required environment variable');
            } else {
                expect(res.statusCode).toBe(503);
                expect(res.body).toMatchObject({ status: 'ERROR', code: 'CLIENT_INIT_FAILED' });
                expect(res.body.message).toContain('BLOCKFROST_API_KEY');
                expect(res.body.message).toContain('BLOCKFROST_API_URL');
            }
        };

        it(`POST /prepare/cancel with ${label}`, async () => {
            Object.assign(process.env, env);
            const res = makeRes();
            await handlerOf(ballotRouter, '/prepare/cancel')({ body: cancelBody }, res);
            check(res);
        });

        it(`POST /sweep with ${label}`, async () => {
            Object.assign(process.env, env);
            const res = makeRes();
            await handlerOf(ballotRouter, '/sweep')({ body: {} }, res);
            check(res);
        });
    }
});

describe('BLOCKFROST_API_KEY holding a base URL while BLOCKFROST_API_URL is set', () => {
    const saved: Record<string, string | undefined> = {};
    const DEMETER = 'https://secretlabel.cardano-preprod.blockfrost-m1.dmtr.host/api/v0';

    beforeEach(() => {
        for (const name of ['BLOCKFROST_API_KEY', 'BLOCKFROST_API_URL']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        process.env.BLOCKFROST_API_URL = 'https://h.test/api/v0';
        process.env.BLOCKFROST_API_KEY = DEMETER;
        vi.spyOn(hydraMonitor, 'headStatus', 'get').mockReturnValue('IDLE' as any);
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });

    for (const [path, body] of [['/prepare/cancel', cancelBody], ['/sweep', {}]] as Array<[string, any]>) {
        it(`POST ${path} is refused with 503 CLIENT_INIT_FAILED and no value in the message`, async () => {
            const res = makeRes();
            await handlerOf(ballotRouter, path)({ body }, res);
            expect(res.statusCode).toBe(503);
            expect(res.body).toMatchObject({ status: 'ERROR', code: 'CLIENT_INIT_FAILED' });
            expect(res.body.message).toContain('BLOCKFROST_API_KEY');
            expect(res.body.message).toContain('BLOCKFROST_API_URL');
            expect(res.body.message).not.toContain('secretlabel');
            expect(res.body.message).not.toContain('h.test');
        });
    }
});

describe('a key with a known provider format against another provider host', () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        for (const name of ['BLOCKFROST_API_KEY', 'BLOCKFROST_API_URL']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        process.env.BLOCKFROST_API_URL = 'https://preprod.insight.iagon.com/api/v0';
        process.env.BLOCKFROST_API_KEY = 'nxs_secretkey123';
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });

    it('POST /prepare/cancel is refused with 503 CLIENT_INIT_FAILED naming the provider', async () => {
        const res = makeRes();
        await handlerOf(ballotRouter, '/prepare/cancel')({ body: cancelBody }, res);
        expect(res.statusCode).toBe(503);
        expect(res.body).toMatchObject({ status: 'ERROR', code: 'CLIENT_INIT_FAILED' });
        expect(res.body.message).toContain('Nexus');
        expect(res.body.message).toContain('BLOCKFROST_API_URL');
        expect(res.body.message).not.toContain('nxs_secretkey123');
        expect(res.body.message).not.toContain('insight.iagon.com');
    });
});

describe('a BLOCKFROST_API_URL that is not an http or https URL', () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        for (const name of ['BLOCKFROST_API_KEY', 'BLOCKFROST_API_URL']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        process.env.BLOCKFROST_API_URL = 'preprod.insight.iagon.com';
        process.env.BLOCKFROST_API_KEY = 'preprodKEY';
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });

    it('POST /sweep is refused with 503 CLIENT_INIT_FAILED naming the variable but not its value', async () => {
        const res = makeRes();
        await handlerOf(ballotRouter, '/sweep')({ body: {} }, res);
        expect(res.statusCode).toBe(503);
        expect(res.body).toMatchObject({ status: 'ERROR', code: 'CLIENT_INIT_FAILED' });
        expect(res.body.message).toContain('BLOCKFROST_API_URL');
        expect(res.body.message).not.toContain('insight.iagon.com');
    });
});

describe('POST /start Blockfrost guard', () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        for (const name of ['BLOCKFROST_API_KEY', 'BLOCKFROST_API_URL']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        vi.spyOn(hydraMonitor, 'headStatus', 'get').mockReturnValue('IDLE' as any);
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });

    const start = async () => {
        const res = makeRes();
        await handlerOf(lifecycleRouter, '/start')({ body: startBody }, res);
        return res;
    };

    for (const [label, env] of [
        ['the URL alone', { BLOCKFROST_API_URL: 'https://h.test/api/v0' }],
        ['the URL and a key', { BLOCKFROST_API_URL: 'https://h.test', BLOCKFROST_API_KEY: 'preprodKEY' }],
    ] as Array<[string, Record<string, string>]>) {
        it(`refuses with ${label}, naming the URL and Wrangler`, async () => {
            Object.assign(process.env, env);
            const res = await start();
            expect(res.statusCode).toBe(503);
            expect(res.body).toMatchObject({ status: 'ERROR', code: 'CLIENT_INIT_FAILED' });
            expect(res.body.message).toContain('BLOCKFROST_API_URL');
            expect(res.body.message).toContain('Wrangler');
        });
    }

    it('passes the guard with the key alone', async () => {
        process.env.BLOCKFROST_API_KEY = 'preprodKEY';
        const res = await start();
        expect(res.body?.message ?? '').not.toContain('BLOCKFROST_API_URL');
        expect(res.body?.message ?? '').not.toContain('Missing required environment variable');
    });

    it('treats a blank URL as unset', async () => {
        process.env.BLOCKFROST_API_URL = '   ';
        process.env.BLOCKFROST_API_KEY = 'preprodKEY';
        const res = await start();
        expect(res.body?.message ?? '').not.toContain('BLOCKFROST_API_URL');
    });

    it('with neither set, names BLOCKFROST_API_KEY', async () => {
        const res = await start();
        expect(res.statusCode).toBe(503);
        expect(res.body).toMatchObject({ status: 'ERROR', code: 'CLIENT_INIT_FAILED' });
        expect(res.body.message).toBe('Missing required environment variable: BLOCKFROST_API_KEY');
    });
});
