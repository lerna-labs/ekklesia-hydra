/**
 * driveHeadToFinal waits for FINAL until the head's contestation deadline plus
 * CLOSE_FINAL_BUFFER_MS, and keeps sending Fanout when FANOUT_POSSIBLE arrives
 * late. Drives the shared HydraMonitor with synthetic messages under fake timers.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { driveHeadToFinal, hydraMonitor, CLOSE_FINAL_BUFFER_MS } from '../src/helpers.js';

const T0 = Date.parse('2026-11-30T00:00:00Z');
const monitor = hydraMonitor as any;
let sent: any[];

const emit = (msg: any) => monitor.onMessage({ seq: 1, timestamp: new Date().toISOString(), headId: 'h', ...msg });
const deadlineIn = (ms: number) => new Date(Date.now() + ms).toISOString();

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    sent = [];
    monitor._headStatus = 'OPEN';
    monitor._events = [];
    vi.spyOn(hydraMonitor.ws, 'send').mockImplementation(((m: any) => { sent.push(m.tag); }) as any);
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('driveHeadToFinal close wait', () => {
    it('sends Fanout on a FANOUT_POSSIBLE that arrives after the old 600s window, then resolves', async () => {
        const p = driveHeadToFinal('test');
        let settled: string | null = null;
        p.then(() => { settled = 'ok'; }, (e) => { settled = e.message; });

        emit({ tag: 'HeadIsClosed', contestationDeadline: deadlineIn(480_000) });
        await vi.advanceTimersByTimeAsync(700_000);
        expect(settled).toBeNull();
        expect(sent).toEqual(['Close']);

        emit({ tag: 'ReadyToFanout' });
        expect(sent).toEqual(['Close', 'Fanout']);
        await vi.advanceTimersByTimeAsync(4_000);
        emit({ tag: 'HeadIsFinalized' });
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe('ok');
    });

    it('times out only once the deadline plus the buffer has passed', async () => {
        const p = driveHeadToFinal('test');
        const result = p.then(() => 'ok', (e) => e.message as string);

        emit({ tag: 'HeadIsClosed', contestationDeadline: deadlineIn(480_000) });
        let settled = false;
        result.then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(480_000 + CLOSE_FINAL_BUFFER_MS - 1_000);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await result).toMatch(/Timeout waiting for status "FINAL"/);
    });

    it('fails if Close never produces HeadIsClosed', async () => {
        const result = driveHeadToFinal('test').then(() => 'ok', (e) => e.message as string);
        await vi.advanceTimersByTimeAsync(301_000);
        expect(await result).toMatch(/Timeout waiting for message "HeadIsClosed"/);
    });

    it('on entry in CLOSED, derives the wait from the recorded deadline and fans out when ready', async () => {
        emit({ tag: 'HeadIsClosed', contestationDeadline: deadlineIn(400_000) });
        const p = driveHeadToFinal('test');
        let done = false;
        p.then(() => { done = true; });

        await vi.advanceTimersByTimeAsync(650_000);
        expect(done).toBe(false);
        emit({ tag: 'ReadyToFanout' });
        expect(sent).toEqual(['Fanout']);
        emit({ tag: 'HeadIsFinalized' });
        await vi.advanceTimersByTimeAsync(0);
        expect(done).toBe(true);
    });

    it('on entry in FANOUT_POSSIBLE, sends Fanout once and waits for FINAL', async () => {
        emit({ tag: 'HeadIsClosed', contestationDeadline: deadlineIn(-1_000) });
        emit({ tag: 'ReadyToFanout' });
        const p = driveHeadToFinal('test');
        expect(sent).toEqual(['Fanout']);
        emit({ tag: 'HeadIsFinalized' });
        await p;
        expect(sent).toEqual(['Fanout']);
    });

    it('on entry in FANOUT_POSSIBLE with a deadline long past, still sends Fanout and resolves on HeadIsFinalized', async () => {
        emit({ tag: 'HeadIsClosed', contestationDeadline: deadlineIn(-(CLOSE_FINAL_BUFFER_MS + 60_000)) });
        emit({ tag: 'ReadyToFanout' });
        const p = driveHeadToFinal('test');
        let settled: string | null = null;
        p.then(() => { settled = 'ok'; }, (e) => { settled = e.message; });
        expect(sent).toEqual(['Fanout']);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(settled).toBeNull();
        emit({ tag: 'HeadIsFinalized' });
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe('ok');
    });
});
