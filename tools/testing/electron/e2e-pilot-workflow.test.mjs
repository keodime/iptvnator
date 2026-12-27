import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';

const workflows = new URL('../../../.github/workflows/', import.meta.url);
const read = (name) => parse(readFileSync(new URL(name, workflows), 'utf8'));

test('pilot cannot trigger on push, PR, reusable call or schedule and uses exactly one standard read-only runner', () => {
    const workflow = read('e2e-tests.yaml');
    assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
    assert.deepEqual(Object.keys(workflow.jobs), ['pilot']);
    assert.deepEqual(workflow.permissions, { contents: 'read' });
    assert.equal(workflow.on.workflow_dispatch.inputs.confirm.required, true);
    assert.equal(
        workflow.on.workflow_dispatch.inputs.expected_sha.required,
        true
    );
    const job = workflow.jobs.pilot;
    assert.equal(job['runs-on'], 'ubuntu-latest');
    assert.equal(job['timeout-minutes'], 50);
    assert.equal(job.strategy, undefined);
    for (const text of [
        "github.repository == 'keodime/iptvnator'",
        "github.ref == 'refs/heads/experiment/ci-electron-pair-linux-dec27'",
        "github.event_name == 'workflow_dispatch'",
        "inputs.confirm == 'QUALIFY_SINGLE_PAIR'",
        'github.sha == inputs.expected_sha',
    ]) {
        assert.ok(job.if.includes(text));
    }
    assert.equal(
        job.steps.find((s) => s.uses?.startsWith('actions/checkout')).with[
            'persist-credentials'
        ],
        false
    );
    assert.equal(
        job.steps.find((s) => s.uses?.startsWith('actions/setup-node')).with[
            'package-manager-cache'
        ],
        false
    );
    const allowedActions = [
        'actions/checkout@v7',
        'pnpm/action-setup@v6.1.1',
        'actions/setup-node@v7.2.0',
        'actions/cache/restore@v6',
        'actions/upload-artifact@v7',
    ];
    assert.deepEqual(
        job.steps.filter((s) => s.uses).map((s) => s.uses),
        allowedActions
    );
    const serial = job.steps.findIndex((s) => s.run?.endsWith('2 serial'));
    const parallel = job.steps.findIndex((s) => s.run?.endsWith('2 parallel'));
    assert.ok(serial > 0 && parallel === serial + 1);
    assert.equal(job.steps[serial].env.IPTVNATOR_EXPERIMENTAL_E2E, '1');
    assert.equal(job.steps[parallel].env.IPTVNATOR_EXPERIMENTAL_E2E, '1');
    assert.equal(job.steps.at(-1).with['retention-days'], 1);
    assert.doesNotMatch(job.steps.at(-1).with.path, /html|video|trace/);
});

test('non-master non-tag experiment push cannot trigger any other current workflow', () => {
    for (const name of readdirSync(workflows).filter((n) =>
        /\.ya?ml$/.test(n)
    )) {
        const on = read(name).on;
        assert.ok(!('workflow_run' in on), name);
        if (!('push' in on)) continue;
        assert.deepEqual(on.push.branches, ['master'], name);
        assert.ok(!on.push['branches-ignore'], name);
    }
});
