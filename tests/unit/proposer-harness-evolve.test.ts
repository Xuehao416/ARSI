import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDelivery } from '../../src/plugins/proposer-harness-evolve/delivery.js';
import {
  readManifest,
  type LedgerState,
} from '../../src/plugins/shared/harness-evolve/state.js';
import {
  reconcileAttribution,
  type ReconciledTask,
} from '../../src/plugins/shared/harness-evolve/reconciliation.js';
import type {
  HarnessChange,
  HarnessPatterns,
  RuntimeContext,
} from '../../src/contracts/index.js';
test('one snapshot enforces edit scope, change identity, evidence links and supported layers before commit', async () => {
  const data = new Map<string, unknown>();
  const file = (path: string, text: string) => ({
    path,
    mode: 420,
    base64: Buffer.from(text).toString('base64'),
  });
  data.set('original', { kind: 'file-tree', files: [file('a', 'old')] });
  let checks = 0;
  const ctx = {
    signal: new AbortController().signal,
    artifacts: {
      readJson: async (ref: string) => data.get(ref),
      putJson: async (v: unknown) => {
        data.set('extracted', v);
        return 'extracted';
      },
    },
    async application(v: unknown) {
      assert.deepEqual(v, {
        action: 'validate',
        parentCandidateRef: 'H',
        artifactRef: 'extracted',
      });
      checks++;
    },
  } as unknown as RuntimeContext;
  const parent = {
    ref: 'H',
    experimentId: 'e',
    artifactRef: 'original',
    parentRef: null,
  };
  const c: HarnessChange = {
    changeId: 'id',
    action: 'modify',
    componentLayer: 'prompt',
    componentIds: [],
    files: ['a'],
    location: 'last line',
    description: 'improve the ending',
    patternIds: ['P'],
    expectedFixes: ['t'],
    expectedBehavior:
      'Check the saved answer against the source before sending it.',
    riskTasks: [],
  };
  const state = {
    trainTaskIds: ['t'],
    changes: [{ ...c, changeId: 'old' }],
  } as LedgerState;
  const p = {
    patterns: [{ patternId: 'P', affectedTaskIds: ['t'] }],
  } as HarnessPatterns;
  const config = { prompt: 'prompt', supportedComponents: ['prompt'] };
  async function verify(
    changes: HarnessChange[],
    content = 'new',
    strict = false,
  ) {
    data.set('delivery', {
      kind: 'file-tree',
      files: [
        file('candidate/a', content),
        file('change-manifest.json', JSON.stringify({ changes })),
      ],
    });
    return validateDelivery(ctx, 'delivery', parent, state, p, {
      ...config,
      requireCrossTaskPattern: strict,
    });
  }
  const historical = { ...c };
  delete historical.expectedBehavior;
  data.set('historical', {
    parentCandidateRef: 'H',
    candidateRef: 'next',
    changes: [historical],
  });
  assert.deepEqual(
    (await readManifest(ctx, 'historical', 'H', 'next')).changes,
    [historical],
  );
  await assert.rejects(verify([historical]), /expectedBehavior/);
  await assert.rejects(
    verify([{ ...c, expectedBehavior: '   ' }]),
    /expectedBehavior/,
  );
  await assert.rejects(verify([]), /match exactly/);
  await assert.rejects(verify([{ ...c, files: ['a', 'b'] }]), /match exactly/);
  await assert.rejects(verify([{ ...c, changeId: 'old' }]), /Duplicate/);
  await assert.rejects(
    verify([{ ...c, componentLayer: 'other' }]),
    /Unsupported/,
  );
  await assert.rejects(
    verify([{ ...c, patternIds: ['other'] }]),
    /Unknown pattern/,
  );
  await assert.rejects(
    verify([{ ...c, riskTasks: ['validation'] }]),
    /training task IDs/,
  );
  await assert.rejects(
    verify([{ ...c, action: 'revert', revertsChangeId: 'unknown' }]),
    /Unknown reverts/,
  );
  await assert.rejects(verify([c], 'new', true), /cross-task/);
  assert.equal(checks, 0);
  assert.equal((await verify([], 'old')).candidateArtifactRef, 'original');
  assert.equal(checks, 0);
  await verify([
    c,
    {
      ...historical,
      changeId: 'other',
      location: 'first line',
      description: 'restore opening',
      action: 'revert',
      revertsChangeId: 'old',
      patternIds: [],
    },
  ]);
  assert.equal(checks, 1);
  assert.deepEqual(data.get('extracted'), {
    kind: 'file-tree',
    files: [file('a', 'new')],
  });
});

test('reconciliation requires both full pass support and verified behavior for a new change', () => {
  const behavior = {
    status: 'observed_all',
    observedRollouts: '2/2',
    originalIssueRecurred: 'no',
    evidencePaths: ['context/evidence/task-0001.json'],
  } as const;
  const task: ReconciledTask = {
    taskId: 't',
    outcomeSignal: 'pass_improved',
    passCountChanged: true,
    evidenceScope: 'checks_incomplete',
    behaviorVerification: {
      ...behavior,
      evidencePaths: [...behavior.evidencePaths],
    },
  };
  assert.equal(
    reconcileAttribution('SUPPORTED', [task], ['t'], true).conclusion,
    'SUPPORTED',
  );
  assert.equal(
    reconcileAttribution(
      'SUPPORTED',
      [{ ...task, behaviorVerification: null }],
      ['t'],
      true,
    ).conclusion,
    'PARTIALLY_SUPPORTED',
  );
  assert.equal(
    reconcileAttribution(
      'SUPPORTED',
      [
        {
          ...task,
          behaviorVerification: {
            ...behavior,
            evidencePaths: [...behavior.evidencePaths],
            originalIssueRecurred: 'partial',
          },
        },
      ],
      ['t'],
      true,
    ).conclusion,
    'CONFLICTING',
  );
});
