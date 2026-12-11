import assert from 'node:assert/strict';
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import {
  agentContract,
  agentbenchContract,
  parseFileTree,
  type HarnessChange,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { object, string, strings } from '../../src/shared/json.js';
import { harnessMeasurement } from '../helpers/harness-evolve.js';
import type { LedgerState } from '../../src/plugins/shared/harness-evolve/state.js';

test('native policy and plugins repair the delivery, run H0 → H1 → H2 and test only the best candidate', async (t) => {
  const registry = new Registry();
  await registerBuiltins(registry);
  const root = await mkdtemp(join(tmpdir(), 'arsi-harness-loop-'));
  const manager = new Manager({ registry, rootDirectory: root });
  t.after(async () => {
    await manager.dispose();
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const example = resolve('examples/harness/dsh-harness-evolve');
  const file = 'plugins/evolve-base/prompts/baseline.md';
  const original = await readFile(join(example, 'baseline', file), 'utf8');
  const calls: {
    ref: string;
    candidate: string;
    ids: string[];
    generation: number;
  }[] = [];
  const trainingIds = ['train/a', 'train/b', 'train/partial'];
  let baselineRollout = 0;
  const evaluator: OperationDefinition = {
    id: 'test.office-evaluator',
    contract: agentbenchContract,
    configSchema: {},
    async create() {
      return {
        async execute(raw, ctx) {
          const v = object(raw),
            ids = strings(v.taskIds),
            candidate = await ctx.readCandidate(string(v.candidateRef));
          const tree = parseFileTree(
            await ctx.artifacts.readJson(candidate.artifactRef),
          );
          assert.ok(
            !tree.files.some((f) => f.path.includes('change-manifest')),
          );
          const content = Buffer.from(
            tree.files.find((f) => f.path === file)!.base64,
            'base64',
          ).toString();
          const generation = [
            original,
            original + 'A\nB\n',
            original + 'A\nC\n',
          ].indexOf(content);
          assert.ok(generation >= 0);
          const baselineRepeat =
            generation === 0 && ids.includes('train/partial')
              ? baselineRollout++
              : null;
          const grades = ids.map((id) =>
            id === 'val'
              ? generation > 0
              : id === 'train/a'
                ? generation > 0 || baselineRepeat === 1
                : id === 'train/b'
                  ? generation !== 1
                  : id !== 'train/partial',
          );
          const partialScore = ids.includes('train/partial')
            ? generation === 0
              ? [0.81, 0.9233][baselineRepeat!]
              : 0.99
            : undefined;
          const ref = await harnessMeasurement(
            ctx,
            candidate.ref,
            ids,
            grades,
            generation,
            ids.map((id) =>
              id === 'train/partial' ? partialScore : undefined,
            ),
          );
          calls.push({ ref, candidate: candidate.ref, ids, generation });
          return { measurementRef: ref };
        },
        async dispose() {},
      };
    },
  };
  const brief =
    'The execution record shows a business fee and the edit outcome.';
  let firstEdits = 0,
    summaries = 0,
    active = 0,
    peak = 0,
    missingReport = false,
    invalidLayer = false,
    forgedQuote = false,
    inventedCoverage = false,
    resolutionWithoutCounterEvidence = false;
  const agent: OperationDefinition = {
    id: 'test.harness-agent',
    contract: agentContract,
    configSchema: {},
    async create() {
      return {
        async execute(raw, ctx) {
          const r = object(raw),
            cwd = string(r.cwd);
          const json = async (path: string) =>
            JSON.parse(await readFile(join(cwd, path), 'utf8'));
          const assertNoGrading = (value: unknown) =>
            assert.doesNotMatch(
              JSON.stringify(value),
              /"passCount"|"bestCandidateRef"|"scoreStatus"|"scoreDelta"|"continuousScores"|"failedCheckIds"|0\.8522|0\.8338|0\.81\b|0\.9233|0\.99\b|private-check-fixture|"candidateOutcome"/,
            );
          if (Array.isArray(r.tools)) {
            let task;
            try {
              task = await json('context/task.json');
            } catch (e) {
              if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT'))
                throw e;
            }
            if (task) {
              active++;
              peak = Math.max(peak, active);
              await new Promise((r) => setTimeout(r, 30));
              active--;
              const text = JSON.stringify(task.rollouts);
              assert.ok(text.includes('visible tail'));
              assert.ok(!text.includes('private thought'));
              assertNoGrading(task);
              assert.match(text, /0\.715%/);
              if (task.mode === 'summary') {
                summaries++;
                assert.equal(task.taskId, 'train/b');
                assert.equal(task.rollouts.length, 1);
                assert.match(
                  await readFile(join(cwd, 'AGENTS.md'), 'utf8'),
                  /fewer than 150 words/,
                );
                await assert.rejects(
                  ctx.callAgentTool('report', {
                    summary: 'word '.repeat(150).trim(),
                  }),
                  /summary under 150 words/,
                );
                await ctx.callAgentTool('report', { summary: brief });
                return { text: 'Complete.' };
              }
              assert.equal(task.rollouts.length, 2);
              if (!missingReport && task.taskId === 'train/a') {
                missingReport = true;
                return { text: 'Incomplete report.' };
              }
              const cite = (rollout: number, quote: string) => ({
                rollout,
                path: 'trajectory.jsonl',
                line: 1,
                quote,
              });
              const finding = {
                status: 'observed',
                publicRequirement: null,
                observation: 'The recorded edit omitted the target object.',
                hypothesis: 'A delivery check might identify the omission.',
                limitations: ['Public task input is unavailable.'],
                evidence: [
                  cite(1, 'visible tail'),
                  cite(1, 'object was omitted'),
                  cite(2, 'object was omitted'),
                ],
                counterEvidence: [],
              };
              if (!forgedQuote) {
                forgedQuote = true;
                await assert.rejects(
                  ctx.callAgentTool('report', {
                    findings: [
                      { ...finding, evidence: [cite(1, 'invented quotation')] },
                    ],
                    limitations: [],
                  }),
                  /Quote must match/,
                );
              }
              if (
                task.taskId === 'train/partial' &&
                task.expectationsToVerify.length
              ) {
                assert.deepEqual(task.expectationsToVerify, [
                  {
                    changeId: 'r1-A',
                    description: 'Edit A',
                    expectedBehavior:
                      'Reopen the source row and verify the value before delivery.',
                    patternIds: ['FP-1'],
                    priorPatterns: [
                      {
                        patternId: 'FP-1',
                        mechanism: 'The edit omits the target object.',
                      },
                    ],
                  },
                ]);
                await ctx.callAgentTool('report', {
                  findings: [],
                  behaviorChecks: [
                    {
                      changeId: 'r1-A',
                      rollouts: [1, 2].map((rollout) => ({
                        rollout,
                        expectedBehaviorStatus: 'observed',
                        originalIssueRecurred: 'no',
                        behaviorEvidence: [
                          cite(
                            rollout,
                            'Reopened the source row and checked the value',
                          ),
                        ],
                        issueEvidence: [
                          cite(rollout, 'delivery includes the target object'),
                        ],
                        limitations: [],
                      })),
                    },
                  ],
                  limitations: [],
                });
              } else {
                assert.deepEqual(task.expectationsToVerify, []);
                await ctx.callAgentTool('report', {
                  findings: [finding],
                  limitations: [],
                });
              }
            } else {
              const input = await json('context/input.json');
              const diagnosis = await json(input.diagnoses[0].path);
              const second = await json(input.diagnoses[1].path);
              const prior = await json('context/prior-patterns.json');
              assertNoGrading(input);
              assertNoGrading(diagnosis);
              assertNoGrading(second);
              assertNoGrading(prior);
              if (input.round === 1) {
                assert.equal(second.summary, brief);
                assert.deepEqual(second.findings, []);
              }
              const issue = {
                patternId: 'FP-1',
                title: 'Missing target object',
                status: input.round === 1 ? 'new' : 'persisting',
                recommendedLayer: 'prompt',
                mechanism: 'The edit omits the target object.',
                findingIds: [
                  diagnosis.findings[0].findingId,
                  ...(input.round === 2 ? [second.findings[0].findingId] : []),
                ],
              };
              const p = { patterns: [issue], priorityOrder: ['FP-1'] };
              if (!invalidLayer) {
                invalidLayer = true;
                await assert.rejects(
                  ctx.callAgentTool('report', {
                    ...p,
                    patterns: [{ ...issue, recommendedLayer: 'unknown' }],
                  }),
                  /recommendedLayer/,
                );
              }
              if (!inventedCoverage) {
                inventedCoverage = true;
                await assert.rejects(
                  ctx.callAgentTool('report', {
                    ...p,
                    patterns: [
                      {
                        ...issue,
                        affectedTaskIds: ['train/a', 'train/b'],
                        frequency: 9,
                      },
                    ],
                  }),
                  /affectedTaskIds|frequency/,
                );
              }
              if (input.round === 2) {
                resolutionWithoutCounterEvidence = true;
                await assert.rejects(
                  ctx.callAgentTool('report', {
                    ...p,
                    patterns: [{ ...issue, status: 'resolved' }],
                  }),
                  /Resolution requires/,
                );
              }
              await ctx.callAgentTool('report', p);
            }
          } else {
            const input = await json('context/input.json');
            const round = input.round;
            assert.match(
              await readFile(join(cwd, 'AGENTS.md'), 'utf8'),
              /delivery\/candidate\/HARNESS_CONTRACT.md/,
            );
            await access(join(cwd, 'delivery/candidate/HARNESS_CONTRACT.md'));
            const evidence = join(cwd, 'context/evidence');
            await access(join(evidence, 'task-0001.json'));
            if (round === 1)
              await assert.rejects(access(join(evidence, 'task-0002.json')), {
                code: 'ENOENT',
              });
            else await access(join(evidence, 'task-0002.json'));
            for (const name of await readdir(join(cwd, 'context'), {
              recursive: true,
            }))
              if (name.endsWith('.json'))
                assertNoGrading(await json('context/' + name));
            const patterns = await json('context/patterns.json');
            const d = await json('context/evidence/task-0001.json');
            assert.deepEqual(
              patterns.patterns[0].affectedTaskIds,
              round === 1 ? ['train/a'] : ['train/a', 'train/b'],
            );
            assert.equal(patterns.patterns[0].frequency, round === 1 ? 2 : 4);
            assert.match(d.findings[0].evidence[0].excerpt, /visible tail/);
            assertNoGrading(patterns);
            assertNoGrading(d);
            assertNoGrading(await json('context/ledger-summary.json'));
            const candidate = join(cwd, 'delivery/candidate', file),
              text = await readFile(candidate, 'utf8');
            const change = (
              changeId: string,
              label: string,
              expectedFixes: string[],
              riskTasks: string[],
            ): HarnessChange => ({
              changeId,
              action: 'modify',
              componentLayer: 'prompt',
              componentIds: [],
              files: [file],
              location: label,
              description: 'Edit ' + label,
              patternIds: ['FP-1'],
              expectedFixes,
              expectedBehavior:
                'Reopen the source row and verify the value before delivery.',
              riskTasks,
            });
            if (round === 1) {
              assert.deepEqual(input.sources, []);
              await assert.rejects(access(join(cwd, 'sources/0')), {
                code: 'ENOENT',
              });
              assert.equal(await json('context/attribution-report.json'), null);
              firstEdits++;
              await writeFile(candidate, original + 'A\nB\n');
              if (firstEdits === 1)
                return { text: 'Edited but omitted manifest.' };
              const hookPath = 'plugins/evolve-base/hooks/observe.js';
              if (firstEdits === 2) {
                await writeFile(
                  join(cwd, 'delivery/candidate', hookPath),
                  'export const = ;',
                );
                await writeFile(
                  join(cwd, 'delivery/change-manifest.json'),
                  JSON.stringify({
                    changes: [
                      {
                        ...change('r1-invalid', 'loader', [], []),
                        files: [file, hookPath],
                      },
                    ],
                  }),
                );
                return { text: 'A syntax error in a declared file.' };
              }
              await writeFile(
                join(cwd, 'delivery/candidate', hookPath),
                await readFile(join(example, 'baseline', hookPath)),
              );
              await writeFile(
                join(cwd, 'delivery/change-manifest.json'),
                JSON.stringify({
                  changes: [
                    change('r1-A', 'A', ['train/partial'], []),
                    change('r1-B', 'B', [], ['train/b']),
                  ],
                }),
              );
            } else {
              assert.equal(text, original + 'A\nB\n');
              assert.equal(
                await readFile(join(cwd, 'sources/0', file), 'utf8'),
                original,
              );
              const report = await json('context/attribution-report.json');
              assertNoGrading(report);
              assert.deepEqual(
                report.perChange.map(
                  (c: { conclusion: string }) => c.conclusion,
                ),
                ['PARTIALLY_SUPPORTED', 'SUSPECTED_HARMFUL'],
              );
              const partial = report.perChange[0];
              const behaviorPath = 'context/evidence/task-0003.json';
              assert.deepEqual(partial.tasks, [
                {
                  taskId: 'train/partial',
                  outcomeSignal: 'partial_progress',
                  passCountChanged: false,
                  evidenceScope: 'checks_incomplete',
                  behaviorVerification: {
                    status: 'observed_all',
                    observedRollouts: '2/2',
                    originalIssueRecurred: 'no',
                    evidencePaths: [behaviorPath],
                  },
                },
              ]);
              assert.match(partial.summary, /partial measured progress/);
              assert.match(partial.summary, /observed in 2\/2 rollouts/);
              assert.ok(
                patterns.patterns.every(
                  (pattern: { affectedTaskIds: string[] }) =>
                    !pattern.affectedTaskIds.includes('train/partial'),
                ),
              );
              const verified = await json(behaviorPath);
              assert.deepEqual(verified.findings, []);
              assert.equal(verified.behaviorChecks[0].rollouts.length, 2);
              assert.match(
                verified.behaviorChecks[0].rollouts[1].issueEvidence[0].excerpt,
                /delivery includes the target object/,
              );
              assert.equal(report.perChange[1].changeId, 'r1-B');
              assert.equal(report.perChange[1].location, 'B');
              await writeFile(candidate, text.replace('B\n', 'C\n'));
              await writeFile(
                join(cwd, 'delivery/change-manifest.json'),
                JSON.stringify({
                  changes: [
                    {
                      ...change('r2-undo-B', 'B', ['train/b'], []),
                      action: 'revert',
                      revertsChangeId: 'r1-B',
                      patternIds: [],
                    },
                    change('r2-C', 'C', [], []),
                  ],
                }),
              );
            }
          }
          return { text: 'Complete.' };
        },
        async dispose() {},
      };
    },
  };
  registry.registerOperation(agent);
  registry.registerOperation(evaluator);
  const recipe = parse(await readFile(join(example, 'recipe.yaml'), 'utf8'));
  recipe.id = 'fixture';
  recipe.bindings.agent = { plugin: agent.id, config: {} };
  recipe.bindings.evaluator = { plugin: evaluator.id, config: {} };
  recipe.bindings.ledger.config.metric = 'successRate';
  recipe.application.config.target.schema = join(example, 'target.yaml');
  recipe.application.config.baseline.directory = join(example, 'baseline');
  recipe.policy.config.dataset = {
    trainTaskIds: trainingIds,
    validationTaskIds: ['val'],
    testTaskIds: ['test'],
  };
  recipe.budget = { operations: 120, elapsedWallMs: 120000 };
  const path = join(root, 'recipe.yaml');
  await writeFile(path, stringify(recipe));
  const run = await manager.run(path, { id: 'rounds' });
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  const out = object(run.output);
  const state = (await manager.artifacts.readJson(
    string(out.ledgerRef),
  )) as LedgerState;
  assert.equal(firstEdits, 3);
  assert.equal(summaries, 1);
  assert.ok(
    missingReport &&
      invalidLayer &&
      forgedQuote &&
      inventedCoverage &&
      resolutionWithoutCounterEvidence,
  );
  assert.ok(peak >= 2);
  assert.deepEqual(
    calls.map(({ generation, ids }) => [generation, ids]),
    [
      [0, ['val']],
      [0, trainingIds],
      [0, trainingIds],
      [1, ['val']],
      [1, trainingIds],
      [1, trainingIds],
      [2, ['val']],
      [2, trainingIds],
      [2, trainingIds],
      [1, ['test']],
    ],
  );
  assert.deepEqual(
    state.history.map((e) => e.round),
    [0, 1, 2],
  );
  assert.equal(out.candidateRef, state.history[1]!.candidateRef);
  assert.equal(out.currentCandidateRef, state.history[2]!.candidateRef);
  assert.equal(state.history[2]!.bestDecision, 'tie');
  const best = calls.filter((c) => c.candidate === out.candidateRef);
  assert.deepEqual(
    out.bestTrainMeasurementRefs,
    best.filter((c) => c.ids.includes('train/a')).map((c) => c.ref),
  );
  assert.equal(
    out.bestValidationMeasurementRef,
    best.find((c) => c.ids.includes('val'))!.ref,
  );
  assert.deepEqual(
    calls
      .filter((c) => c.ids.includes('test'))
      .map((c) => [c.generation, c.ref]),
    [[1, out.testMeasurementRef]],
  );
  const grades = object(
    await manager.artifacts.readJson(state.history[0]!.trainingGradesRef!),
  );
  assert.equal(grades.wholeTaskPassRate, 0.5);
  const scores = grades.scores;
  assert.ok(Array.isArray(scores));
  assert.deepEqual(
    (object(scores[2]).continuousScores as number[]).slice().sort(),
    [0.81, 0.9233],
  );
  assert.match(JSON.stringify(grades.rollouts), /0\.8522/);
  const attribution = object(
    await manager.artifacts.readJson(state.history[1]!.reportRef!),
  );
  const outcome = object(attribution.candidateOutcome);
  assert.equal(outcome.outcome, 'MIXED');
  assert.deepEqual(outcome.partialProgressTasks, ['train/partial']);
  assert.ok(Array.isArray(outcome.tasks));
  assert.deepEqual(object(outcome.tasks[0]).observedFailedCheckChanges, {
    newlyObserved: [],
    previouslyObservedOnly: ['private-check-fixture'],
    complete: false,
  });
  const partial = object(outcome.tasks[2]);
  assert.equal(partial.previousPassCount, 0);
  assert.equal(partial.passCount, 0);
  assert.equal(partial.checkScope, 'incomplete');
  assert.equal(partial.outcomeSignal, 'partial_progress');
  const currentGrades = object(
    await manager.artifacts.readJson(state.history[1]!.trainingGradesRef!),
  );
  assert.ok(Array.isArray(currentGrades.scores));
  assert.deepEqual(
    object(currentGrades.scores[2]).continuousScores,
    [0.99, 0.99],
  );
  assert.match(JSON.stringify(currentGrades.rollouts), /private-check-fixture/);
  assert.match(JSON.stringify(attribution.componentTelemetry), /component-1/);
  assert.equal(state.changes[2]!.revertsChangeId, 'r1-B');
});
