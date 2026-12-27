import { execFileSync, spawn } from 'node:child_process';
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    findPlaywrightJsonReports,
    loadPlaywrightReports,
    verifyShardReports,
} from '../../coverage/e2e-shard-reports.mjs';

// Local experimental harness, deliberately not invoked by CI. No PR failure
// budget changes: qualification is unlimited/full-suite only, not a PR gate.
export const weights = '53:106:74:61:77:70:45:43';
export const shardTotal = 8;
const require = createRequire(import.meta.url);

export function planPair(pair, root, privateRoot, environment = {}) {
    if (!Number.isInteger(pair) || pair < 1 || pair > 4) {
        throw new Error('pair must be an integer from 1 to 4');
    }
    return [2 * pair - 1, 2 * pair].map((shard) => {
        const lane = `shard-${shard}`;
        const home = join(privateRoot, lane, 'home');
        const tmp = join(privateRoot, lane, 'tmp');
        const run = join(privateRoot, lane, 'run');
        const result = join(root, lane, 'results');
        const report = join(root, lane, 'html');
        const artifacts = join(root, lane, 'artifacts');
        const env = { ...environment };
        for (const key of [
            'PORT',
            'DISPLAY',
            'XAUTHORITY',
            'DBUS_SESSION_BUS_ADDRESS',
            'IPTVNATOR_E2E_SOURCE_SYNC',
            'IPTVNATOR_E2E_HOSTED_SERVER',
            'IPTVNATOR_E2E_PACKAGED_EXECUTABLE',
            'IPTVNATOR_E2E_REQUIRE_PACKAGED_FRAME_COPY',
            'IPTVNATOR_ENABLE_EMBEDDED_MPV_FRAME_COPY',
        ]) {
            delete env[key];
        }
        Object.assign(env, {
            CI: 'true',
            HOST: '127.0.0.1',
            IPTVNATOR_ALLOW_PRIVATE_NETWORK_URLS: '1',
            MOCK_PORT: String(3320 + 2 * (shard - 1)),
            XTREAM_MOCK_PORT: String(3321 + 2 * (shard - 1)),
            HOME: home,
            TMPDIR: tmp,
            TMP: tmp,
            TEMP: tmp,
            XDG_CONFIG_HOME: join(home, 'config'),
            XDG_CACHE_HOME: join(home, 'cache'),
            XDG_DATA_HOME: join(home, 'data'),
            XDG_RUNTIME_DIR: run,
            PWTEST_SHARD_WEIGHTS: weights,
            PLAYWRIGHT_HTML_OUTPUT_DIR: report,
            PLAYWRIGHT_JSON_OUTPUT_FILE: join(result, 'results.json'),
            PLAYWRIGHT_HTML_OPEN: 'never',
        });
        return {
            shard,
            home,
            tmp,
            run,
            result,
            report,
            artifacts,
            env,
            display: String(100 + shard),
            time: join(root, lane, 'time.txt'),
        };
    });
}

function checkReports(reports, expectedTotal) {
    const check = verifyShardReports(reports);
    if (
        !check.ok ||
        reports.length !== expectedTotal ||
        reports.some(({ shard }) => shard?.total !== expectedTotal)
    ) {
        throw new Error(
            `Invalid ${expectedTotal}-shard suite: ${check.problems.join('; ')}`
        );
    }
}

function visitSuites(suites, callback) {
    for (const suite of suites ?? []) {
        for (const spec of suite.specs ?? []) {
            for (const test of spec.tests ?? []) callback(spec, test);
        }
        visitSuites(suite.suites, callback);
    }
}

function testMap(reports) {
    const result = new Map();
    for (const { report } of reports) {
        visitSuites(report.suites, (spec, test) => {
            if (!spec.id || !test.projectId)
                throw new Error('Missing exact test identity');
            const key = JSON.stringify([spec.id, test.projectId]);
            if (result.has(key)) throw new Error(`Duplicate test ${key}`);
            result.set(key, test);
        });
    }
    if (!result.size) throw new Error('No discovered tests');
    return result;
}

export function verifyExperimentSuites(baseline, experiment, discovery) {
    checkReports(baseline, 4);
    checkReports(experiment, 8);
    const expected = testMap([{ report: discovery }]);
    const before = testMap(baseline);
    const after = testMap(experiment);
    if (before.size !== expected.size || after.size !== expected.size) {
        throw new Error('Discovery, baseline and experiment counts differ');
    }
    for (const [key, discovered] of expected) {
        const a = before.get(key);
        const b = after.get(key);
        if (!a || !b) throw new Error(`Missing exact test ${key}`);
        if (
            a.expectedStatus !== b.expectedStatus ||
            (discovered.expectedStatus === 'skipped' &&
                b.expectedStatus !== 'skipped')
        ) {
            throw new Error(`Changed expected test status ${key}`);
        }
        const last = (test) => test.results?.at(-1)?.status;
        if (a.expectedStatus === 'skipped') {
            if (last(a) !== 'skipped' || last(b) !== 'skipped') {
                throw new Error(`Changed skip status ${key}`);
            }
        } else if (
            a.expectedStatus !== 'passed' ||
            last(a) !== 'passed' ||
            last(b) !== 'passed' ||
            b.results.length > a.results.length
        ) {
            throw new Error(`Regression or increased retries: ${key}`);
        }
    }
    return expected.size;
}

function prepareLane(lane) {
    for (const path of [
        lane.home,
        lane.tmp,
        lane.run,
        lane.result,
        lane.report,
        lane.artifacts,
    ]) {
        mkdirSync(path, { recursive: true, mode: 0o700 });
    }
}

function launch(lane, cli, workspace, children) {
    const child = spawn(
        '/usr/bin/time',
        [
            '-v',
            '-o',
            lane.time,
            'dbus-run-session',
            '--',
            'xvfb-run',
            `--server-num=${lane.display}`,
            `--auth-file=${join(lane.run, 'xauthority')}`,
            '--server-args=-screen 0 1280x960x24',
            process.execPath,
            cli,
            'test',
            '--config=apps/electron-backend-e2e/playwright.config.ts',
            '--workers=1',
            `--shard=${lane.shard}/${shardTotal}`,
            '--max-failures=0',
            `--output=${lane.artifacts}`,
        ],
        { cwd: workspace, env: lane.env, stdio: 'inherit', detached: true }
    );
    children.add(child);
    return new Promise((done) => {
        let failed = false;
        child.once('error', (error) => {
            failed = true;
            console.error(error.message);
        });
        child.once('close', (code, signal) => {
            children.delete(child);
            done({ shard: lane.shard, code: failed ? 1 : code, signal });
        });
    });
}

async function run() {
    // Refuse real desktops, normal PR runs and non-ephemeral callers. This is
    // a manual full-suite qualification tool, never a required workflow gate.
    if (
        process.platform !== 'linux' ||
        process.env.GITHUB_ACTIONS !== 'true' ||
        process.env.CI !== 'true' ||
        process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
        process.env.IPTVNATOR_EXPERIMENTAL_E2E !== '1' ||
        !process.env.RUNNER_TEMP
    ) {
        throw new Error(
            'Requires opted-in ephemeral GitHub Linux manual experiment'
        );
    }
    if (availableParallelism() < 4 || totalmem() < 8 * 1024 ** 3) {
        throw new Error(
            'Insufficient runner CPU or memory for concurrency experiment'
        );
    }
    const pair = Number(process.argv[2]);
    const workspace = process.cwd();
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: workspace,
        encoding: 'utf8',
    }).trim();
    if (head !== process.env.GITHUB_SHA || !process.env.GITHUB_RUN_ID)
        throw new Error('Cannot prove exact runner SHA/run');
    const root = resolve(
        workspace,
        'dist',
        'electron-e2e-experiment',
        `pair-${pair}`
    );
    if (!Number.isInteger(pair) || pair < 1 || pair > 4)
        throw new Error('Invalid pair');
    mkdirSync(dirname(root), { recursive: true });
    mkdirSync(root, { mode: 0o700 }); // no stale/overwritten evidence
    const privateRoot = mkdtempSync(
        join(process.env.RUNNER_TEMP, 'electron-e2e-experiment-')
    );
    const lanes = planPair(pair, root, privateRoot, process.env);
    const cli = require.resolve('@playwright/test/cli');
    lanes.forEach(prepareLane);
    const children = new Set();
    let cancelled = false;
    let killTimer;
    const signalAll = (signal) => {
        for (const child of children) {
            if (child.pid) {
                try {
                    process.kill(-child.pid, signal);
                } catch (error) {
                    if (error.code !== 'ESRCH') console.error(error.message);
                }
            }
        }
    };
    const cancel = () => {
        if (cancelled) return;
        cancelled = true;
        signalAll('SIGTERM');
        killTimer = setTimeout(() => signalAll('SIGKILL'), 5000);
    };
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    const started = Date.now();
    try {
        const results = await Promise.allSettled(
            lanes.map(async (lane) => launch(lane, cli, workspace, children))
        );
        const outcomes = results.map((result, index) =>
            result.status === 'fulfilled'
                ? result.value
                : {
                      shard: lanes[index].shard,
                      code: 1,
                      signal: null,
                      error: String(result.reason),
                  }
        );
        writeFileSync(
            join(root, 'experiment-provenance.json'),
            JSON.stringify(
                {
                    schema: 1,
                    head: process.env.GITHUB_SHA,
                    runId: process.env.GITHUB_RUN_ID,
                    pair,
                    weights,
                    cpus: availableParallelism(),
                    memoryBytes: totalmem(),
                    elapsedMs: Date.now() - started,
                    results: outcomes,
                    cancelled,
                },
                null,
                2
            )
        );
        if (
            cancelled ||
            outcomes.some(({ code, signal }) => code !== 0 || signal)
        )
            process.exitCode = 1;
    } finally {
        clearTimeout(killTimer);
        process.removeListener('SIGINT', cancel);
        process.removeListener('SIGTERM', cancel);
    }
}

export function verifyExperimentProvenance(records, expectedHead) {
    if (!/^[a-f0-9]{40}$/.test(expectedHead ?? '') || records.length !== 4) {
        throw new Error('Four experiment pair records and exact SHA required');
    }
    const pairs = new Set();
    const runIds = new Set();
    for (const record of records) {
        const { schema, head, pair, runId, cancelled, results } = record;
        if (
            schema !== 1 ||
            head !== expectedHead ||
            record.weights !== weights ||
            !Number.isInteger(pair) ||
            pair < 1 ||
            pair > 4 ||
            pairs.has(pair) ||
            typeof runId !== 'string' ||
            !runId ||
            cancelled !== false ||
            !Array.isArray(results) ||
            results.length !== 2 ||
            results.some(({ code, signal }) => code !== 0 || signal) ||
            results[0].shard !== 2 * pair - 1 ||
            results[1].shard !== 2 * pair
        ) {
            throw new Error(
                'Invalid, stale, duplicate or failed experiment pair'
            );
        }
        pairs.add(pair);
        runIds.add(runId);
    }
    if (runIds.size !== 1) throw new Error('Mixed experiment runs');
}

function provenanceFiles(root) {
    return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
        const path = join(root, entry.name);
        if (entry.isDirectory()) return provenanceFiles(path);
        return entry.isFile() && entry.name === 'experiment-provenance.json'
            ? [path]
            : [];
    });
}

function verifyFromFiles(baseline, experiment, discovery, expectedHead) {
    if (![baseline, experiment, discovery, expectedHead].every(Boolean))
        throw new Error(
            'Expected --verify BASELINE_DIR EXPERIMENT_DIR DISCOVERY_JSON EXPECTED_SHA'
        );
    verifyExperimentProvenance(
        provenanceFiles(experiment).map((file) =>
            JSON.parse(readFileSync(file, 'utf8'))
        ),
        expectedHead
    );
    const count = verifyExperimentSuites(
        loadPlaywrightReports(findPlaywrightJsonReports(baseline)),
        loadPlaywrightReports(findPlaywrightJsonReports(experiment)),
        JSON.parse(readFileSync(discovery, 'utf8'))
    );
    console.log(
        `Verified ${count} exact discovered test identities, outcomes and retry bounds`
    );
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    Promise.resolve()
        .then(() =>
            process.argv[2] === '--verify'
                ? verifyFromFiles(...process.argv.slice(3))
                : run()
        )
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}
