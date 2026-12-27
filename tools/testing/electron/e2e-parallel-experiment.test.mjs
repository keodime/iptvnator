import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    planPair,
    verifyExperimentSuites,
    verifyExperimentProvenance,
    verifyDiscoveryPartition,
    verifyPilotPair,
    verifyPilotProvenance,
    weights,
} from './e2e-parallel-experiment.mjs';

function fixture() {
    const specs = Array.from({ length: 16 }, (_, i) => ({
        id: `test-${i}`,
        file: `fixture-${i}.e2e.ts`,
        tests: [
            {
                projectId: 'electron',
                expectedStatus: i === 2 ? 'skipped' : 'passed',
                results: [{ status: i === 2 ? 'skipped' : 'passed' }],
            },
        ],
    }));
    const make = (total) =>
        Array.from({ length: total }, (_, i) => ({
            path: `shard-${i + 1}/results.json`,
            shard: { current: i + 1, total },
            report: {
                suites: [
                    {
                        specs: specs.slice(
                            i * (16 / total),
                            (i + 1) * (16 / total)
                        ),
                    },
                ],
            },
        }));
    return {
        baseline: structuredClone(make(4)),
        experiment: structuredClone(make(8)),
        discovery: { suites: [{ specs: structuredClone(specs) }] },
    };
}

test('eight children across four pairs never share mutable addresses or output', () => {
    const lanes = [1, 2, 3, 4].flatMap((pair) =>
        planPair(pair, '/reports', '/private', {
            PORT: '9999',
            DISPLAY: ':0',
            XAUTHORITY: 'old',
            DBUS_SESSION_BUS_ADDRESS: 'old',
            IPTVnator_unchanged: 'example',
            IPTVnator_test: 'safe',
            IPTVNATOR_E2E_SOURCE_SYNC: '1',
        })
    );
    assert.deepEqual(
        lanes.map((l) => l.shard),
        [1, 2, 3, 4, 5, 6, 7, 8]
    );
    assert.equal(
        new Set(lanes.flatMap((l) => [l.env.MOCK_PORT, l.env.XTREAM_MOCK_PORT]))
            .size,
        16
    );
    for (const key of [
        'home',
        'tmp',
        'run',
        'result',
        'report',
        'artifacts',
        'display',
        'time',
    ]) {
        assert.equal(new Set(lanes.map((l) => l[key])).size, 8, key);
    }
    for (const lane of lanes) {
        assert.equal(lane.env.HOST, '127.0.0.1');
        for (const key of [
            'PORT',
            'DISPLAY',
            'XAUTHORITY',
            'DBUS_SESSION_BUS_ADDRESS',
            'IPTVNATOR_E2E_SOURCE_SYNC',
        ])
            assert.equal(lane.env[key], undefined);
        assert.equal(lane.env.IPTVNATOR_ALLOW_PRIVATE_NETWORK_URLS, '1');
    }
    assert.throws(() => planPair(0, '/reports', '/private'), /pair/);
    assert.throws(() => planPair(5, '/reports', '/private'), /pair/);
});

test('identical full four-shard baseline and eight-shard experiment are accepted', () => {
    const { baseline, experiment, discovery } = fixture();
    assert.equal(verifyExperimentSuites(baseline, experiment, discovery), 16);
});

for (const [name, corrupt] of [
    ['missing shard', (f) => f.experiment.pop()],
    ['duplicate shard', (f) => (f.experiment[1].shard.current = 1)],
    ['mixed totals', (f) => (f.experiment[1].shard.total = 4)],
    [
        'duplicate identity',
        (f) => (f.experiment[1].report.suites[0].specs[0].id = 'test-0'),
    ],
    [
        'missing exact identity',
        (f) => (f.experiment[1].report.suites[0].specs[0].id = 'unknown'),
    ],
    [
        'changed skip',
        (f) =>
            (f.experiment[0].report.suites[0].specs[0].tests[0].expectedStatus =
                'skipped'),
    ],
    [
        'changed outcome',
        (f) =>
            (f.experiment[0].report.suites[0].specs[0].tests[0].results[0].status =
                'failed'),
    ],
    [
        'increased retries',
        (f) =>
            f.experiment[0].report.suites[0].specs[0].tests[0].results.unshift({
                status: 'failed',
            }),
    ],
    [
        'baseline omitted test',
        (f) => f.baseline[0].report.suites[0].specs.pop(),
    ],
]) {
    test(`qualification rejects ${name}`, () => {
        const f = fixture();
        corrupt(f);
        assert.throws(() =>
            verifyExperimentSuites(f.baseline, f.experiment, f.discovery)
        );
    });
}

const expectedHead = 'a'.repeat(40);
function records() {
    return [1, 2, 3, 4].map((pair) => ({
        schema: 1,
        head: expectedHead,
        runId: '100',
        weights,
        pair,
        cancelled: false,
        results: [
            { shard: 2 * pair - 1, code: 0, signal: null },
            { shard: 2 * pair, code: 0, signal: null },
        ],
    }));
}

test('provenance requires all exact successful pairs from one head and run', () => {
    verifyExperimentProvenance(records(), expectedHead);
    for (const mutate of [
        (r) => r.pop(),
        (r) => (r[3].pair = 1),
        (r) => (r[0].head = 'b'.repeat(40)),
        (r) => (r[0].runId = '101'),
        (r) => (r[0].results[1].code = 1),
        (r) => (r[0].cancelled = true),
        (r) => (r[0].results[1].shard = 3),
        (r) => (r[0].weights = '1:1:1:1:1:1:1:1'),
    ]) {
        const r = records();
        mutate(r);
        assert.throws(() => verifyExperimentProvenance(r, expectedHead));
    }
});

test('pilot verifies the complete discovery partition but only claims selected pair execution', () => {
    const f = fixture();
    assert.equal(verifyDiscoveryPartition(f.discovery, f.experiment), 16);
    const selected = f.experiment.slice(2, 4);
    assert.equal(
        verifyPilotPair(f.experiment, selected, structuredClone(selected), 2),
        4
    );
    const damaged = structuredClone(f.experiment);
    damaged[0].report.suites[0].specs[0].tests[0].expectedStatus = 'skipped';
    assert.throws(
        () => verifyDiscoveryPartition(f.discovery, damaged),
        /Discovery partition/
    );
    assert.throws(
        () =>
            verifyPilotPair(
                f.experiment,
                selected,
                [selected[0], selected[0]],
                2
            ),
        /matching subshards/
    );
    assert.throws(
        () =>
            verifyPilotPair(
                f.experiment,
                selected,
                f.experiment.slice(4, 6),
                2
            ),
        /matching subshards/
    );
    const extraRetry = structuredClone(selected);
    extraRetry[0].report.suites[0].specs[0].tests[0].results.unshift({
        status: 'failed',
    });
    assert.throws(
        () => verifyPilotPair(f.experiment, selected, extraRetry, 2),
        /increased retries/
    );
});

test('pilot modes must be exact-head same-run successful pair provenance', () => {
    const serial = {
        ...records()[1],
        mode: 'serial',
        elapsedMs: 1000,
        runAttempt: '1',
    };
    const parallel = {
        ...records()[1],
        mode: 'parallel',
        elapsedMs: 600,
        runAttempt: '1',
    };
    verifyPilotProvenance(serial, parallel, expectedHead, 2);
    for (const bad of [
        { ...parallel, mode: 'serial' },
        { ...parallel, runId: 'other' },
        { ...parallel, runAttempt: '2' },
        { ...parallel, elapsedMs: 0 },
        { ...parallel, head: 'b'.repeat(40) },
        { ...parallel, pair: 1 },
        {
            ...parallel,
            results: [{ shard: 3, code: 1, signal: null }, parallel.results[1]],
        },
    ])
        assert.throws(() =>
            verifyPilotProvenance(serial, bad, expectedHead, 2)
        );
});
