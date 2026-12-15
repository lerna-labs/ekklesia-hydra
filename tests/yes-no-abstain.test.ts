/**
 * Coverage for the `yes-no-abstain` vote method and the optional per-question
 * `threshold`: definition validation, vote validation, tally, the
 * backend-wire shape and the CIP-179 method-name mapping.
 */

import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { validateBallotDefinition } from '../src/ballot-validation.js';
import { validateSelections } from '../src/routes/voting.js';
import { methodTallyToGroup, tallyVotes, tallyYesNoAbstain } from '../src/routes/settlement.js';
import { fromCip179MethodType, toBallotSurveyDetails, toCip179MethodType, toVoteResponse } from '../src/cip179.js';
import { YES_NO_ABSTAIN } from '../src/types.js';
import type { BallotDefinition, BallotQuestion, VoteEvidence, VoteSelection } from '../src/types.js';

const options = [
    { label: 'Research', value: 1 },
    { label: 'Tooling', value: 2 },
    { label: 'Outreach', value: 3 },
];

function question(overrides: Record<string, unknown> = {}): BallotQuestion {
    return { questionId: 'q1', question: 'Approve?', method: 'yes-no-abstain', options, ...overrides } as BallotQuestion;
}

function ballot(q: BallotQuestion): BallotDefinition {
    return {
        questions: [q],
        roleWeighting: { drep: 'CredentialBased' },
        ekklesia: { acceptedCredentials: ['drep'] },
    } as unknown as BallotDefinition;
}

const defErr = (q: BallotQuestion) => validateBallotDefinition(ballot(q));
const voteErr = (votes: VoteSelection[], q: BallotQuestion = question()) =>
    validateSelections(votes, ballot(q));

const entries = (...e: Array<[number, number]>) => e.map(([option, value]) => ({ option, value }));

describe('answer codes', () => {
    it('are 0 No, 1 Yes, 2 Abstain', () => {
        expect(YES_NO_ABSTAIN).toEqual({ NO: 0, YES: 1, ABSTAIN: 2 });
    });
});

describe('yes-no-abstain definition validation', () => {
    it('accepts a question with options and no threshold', () => {
        expect(defErr(question())).toBeNull();
    });

    it('accepts a single option', () => {
        expect(defErr(question({ options: [options[0]] }))).toBeNull();
    });

    it('refuses a question with no options', () => {
        expect(defErr(question({ options: [] }))).toContain('no options');
        expect(defErr(question({ options: undefined }))).toContain('no options');
    });

    it('still enforces unique non-negative integer option values', () => {
        expect(defErr(question({ options: [options[0], { label: 'Dup', value: 1 }] }))).toContain('duplicate option value');
        expect(defErr(question({ options: [{ label: 'Neg', value: -1 }] }))).toContain('non-negative');
    });
});

describe('threshold validation', () => {
    const t = (numerator: unknown, denominator: unknown) => ({ numerator, denominator });

    it.each(['yes-no-abstain', 'binary', 'single-choice'])('accepts a valid threshold on %s', (method) => {
        expect(defErr(question({ method, threshold: t(1, 2) }))).toBeNull();
        expect(defErr(question({ method, threshold: t(0, 1) }))).toBeNull();
        expect(defErr(question({ method, threshold: t(99, 100) }))).toBeNull();
    });

    it.each([
        ['numerator equal to denominator', t(2, 2)],
        ['numerator above denominator', t(3, 2)],
        ['negative numerator', t(-1, 2)],
        ['zero denominator', t(0, 0)],
        ['negative denominator', t(1, -2)],
        ['fractional numerator', t(0.5, 2)],
        ['fractional denominator', t(1, 2.5)],
        ['string numerator', t('1', 2)],
        ['missing denominator', { numerator: 1 }],
        ['null', null],
        ['array', [1, 2]],
        ['number', 0.5],
    ])('refuses %s', (_name, threshold) => {
        expect(defErr(question({ threshold }))).toContain('threshold');
    });

    it.each(['multi-choice', 'range', 'ranked', 'weighted', 'likert'])('refuses a threshold on %s', (method) => {
        const extra: Record<string, unknown> = {
            range: { valueRange: { min: 0, max: 5 } },
            ranked: { rankCount: 2 },
            weighted: { budget: 10 },
            likert: { ratingRange: { min: 1, max: 5 } },
        };
        const q = question({ method, threshold: t(1, 2), ...(extra[method] ?? {}) });
        expect(defErr(q)).toContain(`not supported on ${method} questions`);
        // The same question without the threshold is valid.
        const { threshold: _drop, ...without } = q as unknown as Record<string, unknown>;
        expect(defErr(without as unknown as BallotQuestion)).toBeNull();
    });
});

describe('known-method allowlist', () => {
    it('refuses an unknown method', () => {
        const err = defErr(question({ method: 'quadratic' }));
        expect(err).toContain('unknown method "quadratic"');
    });

    it('refuses a missing method', () => {
        expect(defErr(question({ method: undefined }))).toContain('unknown method');
    });

    it.each(['binary', 'single-choice', 'yes-no-abstain'])('accepts %s', (method) => {
        expect(defErr(question({ method }))).toBeNull();
    });
});

describe('yes-no-abstain vote validation', () => {
    it('accepts Yes, No and Abstain codes', () => {
        expect(voteErr([{ questionId: 'q1', selection: entries([1, 1], [2, 0], [3, 2]) }])).toBeNull();
    });

    it('allows skipping options', () => {
        expect(voteErr([{ questionId: 'q1', selection: entries([2, 1]) }])).toBeNull();
    });

    it('refuses an empty selection', () => {
        expect(voteErr([{ questionId: 'q1', selection: [] }])).toContain('non-empty');
    });

    it('refuses a plain number[] selection', () => {
        expect(voteErr([{ questionId: 'q1', selection: [1] }])).toContain('non-empty');
    });

    it('refuses an undeclared option', () => {
        expect(voteErr([{ questionId: 'q1', selection: entries([9, 1]) }])).toContain('Invalid option value 9');
    });

    it('refuses a duplicate option', () => {
        expect(voteErr([{ questionId: 'q1', selection: entries([1, 1], [1, 0]) }])).toContain('Duplicate option');
    });

    it.each([3, -1, 1.5])('refuses answer code %s', (value) => {
        expect(voteErr([{ questionId: 'q1', selection: entries([1, value]) }])).toContain(`Answer ${value} is not valid`);
    });

    it('accepts whole-question abstain by default', () => {
        expect(voteErr([{ questionId: 'q1', abstain: true }])).toBeNull();
    });

    it('refuses whole-question abstain under requireAnswer', () => {
        expect(voteErr([{ questionId: 'q1', abstain: true }], question({ requireAnswer: true }))).toContain('requires an answer');
    });

    it('refuses per-option Abstain under requireAnswer but allows Yes, No and skipping', () => {
        const q = question({ requireAnswer: true });
        expect(voteErr([{ questionId: 'q1', selection: entries([1, 2]) }], q)).toContain('requires an answer');
        expect(voteErr([{ questionId: 'q1', selection: entries([1, 1], [2, 0]) }], q)).toBeNull();
    });
});

describe('tallyYesNoAbstain', () => {
    const answer = (...e: Array<[number, number]>): VoteSelection => ({ questionId: 'q1', selection: entries(...e) });

    it('zero-fills every declared option', () => {
        expect(tallyYesNoAbstain([], options)).toEqual({
            method: 'yes-no-abstain',
            results: [
                { option: 1, yes: 0, no: 0, abstain: 0 },
                { option: 2, yes: 0, no: 0, abstain: 0 },
                { option: 3, yes: 0, no: 0, abstain: 0 },
            ],
        });
    });

    it('counts Yes, No and Abstain per option and leaves skipped options out of every count', () => {
        const tally = tallyYesNoAbstain(
            [answer([1, 1], [2, 0], [3, 2]), answer([1, 1], [2, 1]), answer([1, 0])],
            options,
        );
        expect(tally.method === 'yes-no-abstain' && tally.results).toEqual([
            { option: 1, yes: 2, no: 1, abstain: 0 },
            { option: 2, yes: 1, no: 1, abstain: 0 },
            { option: 3, yes: 0, no: 0, abstain: 1 },
        ]);
    });

    it('sorts by option value regardless of declaration order', () => {
        const tally = tallyYesNoAbstain([], [options[2], options[0], options[1]]);
        expect(tally.method === 'yes-no-abstain' && tally.results.map((r) => r.option)).toEqual([1, 2, 3]);
    });

    it('counts only the first entry per option within one ballot', () => {
        const tally = tallyYesNoAbstain([answer([1, 1], [1, 0], [1, 1])], options);
        expect(tally.method === 'yes-no-abstain' && tally.results[0]).toEqual({ option: 1, yes: 1, no: 0, abstain: 0 });
    });

    it('ignores undeclared options, unknown codes and malformed selections', () => {
        const tally = tallyYesNoAbstain(
            [
                answer([9, 1], [1, 7], [2, -1]),
                { questionId: 'q1', selection: [1, 2] },
                { questionId: 'q1', selection: [] },
                { questionId: 'q1' },
            ],
            options,
        );
        expect(tally.method === 'yes-no-abstain' && tally.results.every((r) => r.yes + r.no + r.abstain === 0)).toBe(true);
        expect(tally.method === 'yes-no-abstain' && tally.results).toHaveLength(3);
    });
});

describe('whole-question abstain and backend-wire shape', () => {
    const q = question({ threshold: { numerator: 1, denominator: 2 } });

    function evidence(answers: VoteSelection[]): VoteEvidence {
        return { ekklesia: { credentialHrp: 'drep' }, answers } as unknown as VoteEvidence;
    }

    it('counts a whole-question abstain only in abstainedByRole and the abstain row', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'yna-'));
        try {
            const files: VoteEvidence[] = [
                evidence([{ questionId: 'q1', selection: entries([1, 1], [2, 0]) }]),
                evidence([{ questionId: 'q1', selection: entries([1, 0], [3, 2]) }]),
                evidence([{ questionId: 'q1', abstain: true }]),
            ];
            const voters = [];
            for (const [i, f] of files.entries()) {
                await writeFile(join(dir, `vote-t${i}-v1.json`), JSON.stringify(f));
                voters.push({ tokenName: `t${i}`, version: 1, voteHash: '' });
            }
            const { tallies, votersByQuestionRole } = await tallyVotes(ballot(q), voters, dir);
            const [qt] = tallies;
            expect(qt.method).toBe('yes-no-abstain');
            expect(qt.abstainedByRole).toEqual({ drep: 1, raw: 1 });
            expect(qt.roleResults.raw).toEqual({
                method: 'yes-no-abstain',
                results: [
                    { option: 1, yes: 1, no: 1, abstain: 0 },
                    { option: 2, yes: 0, no: 1, abstain: 0 },
                    { option: 3, yes: 0, no: 0, abstain: 1 },
                ],
            });
            expect(votersByQuestionRole.q1.raw).toBe(3);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('emits Yes counts as rows, the abstain row, and the per-option extension', () => {
        const tally = tallyYesNoAbstain(
            [{ questionId: 'q1', selection: entries([1, 1], [2, 0]) }],
            options,
        );
        const group = methodTallyToGroup(tally, options, 2, 3);
        expect(group.totalVotes).toBe(3);
        expect(group.results).toEqual([
            { id: '1', label: 'Research', count: 1, votingPower: 0 },
            { id: '2', label: 'Tooling', count: 0, votingPower: 0 },
            { id: '3', label: 'Outreach', count: 0, votingPower: 0 },
            { id: 'abstain', label: 'Abstain', count: 2, votingPower: 0 },
        ]);
        expect(group.yesNoAbstain).toEqual({
            results: [
                { option: 1, yes: 1, no: 0, abstain: 0 },
                { option: 2, yes: 0, no: 1, abstain: 0 },
                { option: 3, yes: 0, no: 0, abstain: 0 },
            ],
        });
    });

    it('omits the abstain row and carries no extension for other methods', () => {
        const group = methodTallyToGroup(
            { method: 'single-choice', results: [{ option: 1, count: 2 }] },
            options,
            0,
            2,
        );
        expect(group.results.map((r) => r.id)).toEqual(['1']);
        expect(group.yesNoAbstain).toBeUndefined();
    });
});

describe('CIP-179 method name', () => {
    const urn = 'urn:ekklesia:poll-method:yes-no-abstain:v1';

    it('maps to a custom URN and back', () => {
        expect(toCip179MethodType('yes-no-abstain')).toBe(urn);
        expect(fromCip179MethodType(urn)).toBe('yes-no-abstain');
    });

    it('carries the URN through survey details with the threshold left out', () => {
        const details = toBallotSurveyDetails(ballot(question({ threshold: { numerator: 1, denominator: 2 } })));
        expect(details.questions[0].methodType).toBe(urn);
        expect(fromCip179MethodType(details.questions[0].methodType)).toBe('yes-no-abstain');
        expect(details.questions[0].options).toEqual(['Research', 'Tooling', 'Outreach']);
    });

    it('encodes the answers as a custom value', () => {
        const evidence = {
            specVersion: '0.3.0',
            responderRole: 'drep',
            answers: [{ questionId: 'q1', selection: entries([1, 1], [2, 0]) }],
        } as unknown as VoteEvidence;
        const response = toVoteResponse(evidence, ballot(question()));
        expect(response.answers[0].customValue).toEqual({
            type: 'yes-no-abstain',
            answers: entries([1, 1], [2, 0]),
        });
    });
});
