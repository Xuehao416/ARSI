import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareTraining,
  attribute,
  selectBest,
} from '../../src/plugins/ledger-harness-evolve/attribution.js';
import {
  readRun,
  aggregateRuns,
  type SplitResult,
} from '../../src/plugins/shared/harness-evolve/measurements.js';
import type {
  HarnessChange,
  RuntimeContext,
} from '../../src/contracts/index.js';

function split(
  values: (number | null)[],
  candidateRef = 'H0',
  selection = 0.5,
): SplitResult {
  return {
    candidateRef,
    trainRefs: [],
    validationRef: null,
    scores: values.map((v, i) => ({
      taskId: String(i),
      valid: v === null ? 1 : 2,
      passCount: v ?? 0,
      key: v === null ? null : 'key',
    })),
    selection: { value: selection, key: 'val' },
  };
}
const c: HarnessChange = {
  changeId: 'A',
  componentLayer: 'hook',
  componentIds: ['hook'],
  action: 'modify',
  files: ['hooks/a.js'],
  location: 'pre',
  description: 'guard',
  expectedFixes: ['0'],
  riskTasks: [],
  patternIds: ['p'],
};
test('combined outcome is exclusive, attribution uses declared evidence and separates uncovered regressions', () => {
  const previous = split([0, 2, 2, 1]),
    current = split([1, 1, 0, null], 'H1');
  const o = compareTraining(previous, current);
  assert.equal(o.outcome, 'MIXED');
  assert.equal(o.netDelta, -1);
  assert.deepEqual(o.unknownTasks, ['3']);
  const audit = {
    taskId: '0',
    attemptId: null,
    measurementRef: 'next',
    available: true,
    malformed: 0,
    truncated: false,
    components: [
      {
        componentId: 'hook',
        path: 'hooks/a.js',
        triggered: 3,
        loaded: 1,
        error: 0,
        error_fallback: 0,
        load_error: 0,
      },
    ],
  };
  const a = attribute(
    [c, { ...c, changeId: 'B', expectedFixes: [], riskTasks: ['1'] }],
    o,
    [audit],
  );
  assert.deepEqual(
    a.perChange.map((c) => c.conclusion),
    ['SUPPORTED', 'SUSPECTED_HARMFUL'],
  );
  assert.deepEqual(a.unattributedRegressions, ['2']);
  assert.equal(compareTraining(split([null]), split([1])).outcome, 'UNKNOWN');
  assert.equal(compareTraining(split([2]), split([1])).outcome, 'REGRESSED');
  assert.equal(compareTraining(split([0]), split([1])).outcome, 'IMPROVED');
  assert.equal(compareTraining(split([0]), split([0])).outcome, 'UNCHANGED');
  for (const next of [
    { ...current, selection: null },
    { ...current, selection: { value: 0.99, key: 'different' } },
    current,
  ])
    assert.equal(selectBest(previous, next).best, previous);
  assert.equal(
    selectBest(previous, split([0], 'better', 0.6)).best.candidateRef,
    'better',
  );
});
test('k distinct observations retain missing, cancelled and incomparable grades as unknown', async () => {
  const artifacts = new Map<string, unknown>([
    [
      'items',
      {
        items: [
          {
            id: 'a',
            status: 'succeeded',
            coverage: 'complete',
            comparisonKey: 'conditions',
            evaluation: { artifactRef: 'feedback' },
          },
        ],
      },
    ],
    ['feedback', { scoreStatus: 'valid', passed: true, itemId: 'a' }],
  ]);
  const ctx = {
    readMeasurement: async (ref: string) => ({
      candidateRef: 'H',
      itemsRef: 'items',
      comparisonKey: ref === 'different' ? 'changed' : 'same',
      status: ref === 'cancel' ? 'cancelled' : 'succeeded',
    }),
    artifacts: { readJson: async (r: string) => artifacts.get(r) },
  } as unknown as RuntimeContext;
  const run = (r: string) => readRun(ctx, r, 'H', ['a', 'missing'], 'score');
  const two = aggregateRuns([await run('1'), await run('2')], ['a', 'missing']);
  assert.equal(two[0]!.passCount, 2);
  assert.ok(two[0]!.key);
  assert.equal(two[1]!.key, null);
  for (const ref of ['cancel', 'different'])
    assert.equal(
      aggregateRuns([await run('1'), await run(ref)], ['a', 'missing'])[0]!.key,
      null,
    );
  await assert.rejects(
    readRun(ctx, '1', 'other', ['a'], 'score'),
    /another candidate/,
  );
});

test('continuous training movement preserves exact passes and treats failed checks as auxiliary', () => {
  function measured(
    scores: (number | null)[],
    scoreKey = 'score-definition',
    failedCheckIds = ['private-check-fixture'],
    checksComplete = false,
  ): SplitResult {
    const runs = scores.map((score, index) => ({
      ref: 'rollout-' + index,
      metric: null,
      tasks: [
        {
          taskId: '0',
          passed: score === 1,
          comparisonKey: 'same-conditions',
          grade: {
            score,
            scoreKey,
            failedCheckIds,
            checksComplete,
            attemptId: 'attempt-' + index,
          },
        },
      ],
    }));
    return {
      ...split([0]),
      trainRefs: runs.map((run) => run.ref),
      scores: aggregateRuns(runs, ['0']),
      trainingRuns: runs,
    };
  }
  const previous = measured([0.81, 0.9233]);
  const current = measured([0.99, 0.99], 'score-definition', []);
  const progress = compareTraining(previous, current);
  const task = progress.tasks[0]!;
  assert.deepEqual(current.scores[0]!.continuousScores, [0.99, 0.99]);
  assert.equal(current.scores[0]!.meanScore, 0.99);
  assert.equal(current.scores[0]!.minScore, 0.99);
  assert.equal(current.scores[0]!.scoreComparable, true);
  assert.ok(Math.abs(task.scoreDelta! - 0.12335) < 1e-12);
  assert.equal(task.previousPassCount, 0);
  assert.equal(task.passCount, 0);
  assert.equal(task.delta, 0);
  assert.equal(task.checkScope, 'incomplete');
  assert.deepEqual(progress.improvedTasks, []);
  assert.deepEqual(progress.partialProgressTasks, ['0']);
  const attributed = attribute([c], progress, []).perChange[0]!;
  assert.equal(attributed.conclusion, 'PARTIALLY_SUPPORTED');
  assert.match(attributed.supportingEvidence.join(' '), /partial progress/);
  assert.deepEqual(attributed.taskOutcomes, [
    {
      taskId: '0',
      outcomeSignal: 'partial_progress',
      passCountChanged: false,
      evidenceScope: 'checks_incomplete',
    },
  ]);

  const checksOnly = compareTraining(
    measured([0.81, 0.81], 'score-definition', ['private-check-fixture'], true),
    measured([0.82, 0.82], 'score-definition', [], true),
  );
  assert.equal(checksOnly.tasks[0]!.outcomeSignal, 'unchanged');
  assert.equal(checksOnly.tasks[0]!.checkScope, 'complete');
  assert.deepEqual(
    checksOnly.tasks[0]!.observedFailedCheckChanges?.previouslyObservedOnly,
    ['private-check-fixture'],
  );
  assert.deepEqual(checksOnly.partialProgressTasks, []);
  assert.deepEqual(compareTraining(current, previous).partialRegressionTasks, [
    '0',
  ]);
  assert.equal(
    compareTraining(measured([0.81, 0.81]), measured([0.77, 0.99])).tasks[0]!
      .outcomeSignal,
    'unknown',
  );
  for (const incomparable of [
    measured([0.99, null]),
    measured([0.99, 0.99], 'changed-definition'),
  ]) {
    const result = compareTraining(previous, incomparable).tasks[0]!;
    assert.equal(result.scoreDelta, null);
    assert.equal(result.outcomeSignal, 'unknown');
  }
  assert.equal(
    compareTraining(measured([1, 0.81]), current).tasks[0]!.outcomeSignal,
    'pass_regressed',
  );
});

test('an empty validation split selects by measured training pass@1 and keeps incomparable rollouts unknown', async () => {
  const { measureSplit } = await import(
    '../../src/plugins/shared/harness-evolve/measurements.js'
  );
  const feedback = { itemId: 'a', scoreStatus: 'valid', passed: true };
  const ctx = {
    async readMeasurement(ref: string) {
      return {
        candidateRef: 'H',
        itemsRef: ref,
        status: 'succeeded',
        comparisonKey: 'train',
      };
    },
    artifacts: {
      async readJson(ref: string) {
        if (ref === 'pass' || ref === 'fail')
          return {
            items: [
              {
                id: 'a',
                status: 'succeeded',
                coverage: 'complete',
                comparisonKey: 'train',
                evaluation: { artifactRef: 'grade-' + ref },
              },
            ],
          };
        if (ref === 'missing') return { items: [] };
        return { ...feedback, passed: ref === 'grade-pass' };
      },
    },
  } as unknown as RuntimeContext;
  const config = {
    trainTaskIds: ['a'],
    validationTaskIds: [],
    k: 2,
    metric: 'successRate',
  };
  assert.equal(
    (await measureSplit(ctx, 'H', ['pass', 'fail'], null, config)).selection!
      .value,
    0.5,
  );
  assert.equal(
    (await measureSplit(ctx, 'H', ['pass', 'missing'], null, config)).selection,
    null,
  );
  await assert.rejects(
    measureSplit(ctx, 'H', ['pass', 'pass'], null, config),
    /distinct/,
  );
});
