import assert from 'node:assert/strict';
import test from 'node:test';
import { trainingTraces } from '../../src/plugins/shared/harness-evolve/evidence.js';
import {
  resolveBehaviorChecks,
  resolveCitation,
} from '../../src/plugins/shared/harness-evolve/diagnosis.js';
import type { RuntimeContext } from '../../src/contracts/index.js';
import {
  assertTraining,
  type LedgerState,
} from '../../src/plugins/shared/harness-evolve/state.js';

test('execution projection distinguishes archived tool previews from diagnostic excerpts, and validates citations', async () => {
  const files = {
    a: [
      JSON.stringify({ event: 'loaded', componentId: 'one' }),
      JSON.stringify({ event: 'triggered', componentId: 'one' }),
      JSON.stringify({ event: 'error_fallback_allow', componentId: 'one' }),
      'broken',
      JSON.stringify({
        event: 'deny',
        componentId: 'one',
        callId: 'edit-slide',
      }),
      JSON.stringify({ event: 'audit_truncated' }),
    ].join('\n'),
    b: [
      JSON.stringify({
        type: 'tool_result',
        seq: 20,
        data: {
          callId: 'read-workbook',
          result: 'Workbook preview',
          truncated: true,
          originalBytes: 9904,
          storedBytes: 9904,
          resultRef: 'agent/tool-outputs/workbook-archive.txt',
        },
      }),
      JSON.stringify({ type: 'thinking', text: 'private thought' }),
      JSON.stringify({
        type: 'text',
        text:
          'start ' +
          'x'.repeat(2250) +
          ' cropped middle ' +
          'y'.repeat(2250) +
          ' end',
        thinking: 'private thought',
      }),
      JSON.stringify({
        type: 'tool_call',
        seq: 84,
        data: { callId: 'edit-slide', input: 'M-407 and DEC-044' },
      }),
      JSON.stringify({ type: 'text', text: 'later output '.repeat(400) }),
    ].join('\n'),
    c: 'M-407 and DEC-044\nBusiness fee 0.715%',
    d: 'Update the specified slide object in place.',
  };
  const entries = [
    {
      itemId: 'task/1',
      attemptId: 'i',
      kind: 'trajectory',
      files: [
        { path: 'a', source: { path: 'runtime-events.jsonl' } },
        {
          path: 'b',
          source: {
            path: 'trajectory.jsonl',
            artifactRef: 'trace',
            pointer: '/files/0',
          },
        },
        { path: 'c', source: { path: 'tool-outputs/workbook-archive.txt' } },
      ],
    },
    {
      itemId: 'task/1',
      attemptId: 'i',
      kind: 'trajectory',
      files: [{ path: 'd', source: { pointer: '' } }],
    },
    {
      itemId: 'task/1',
      attemptId: 'i',
      kind: 'delivery',
      files: [
        {
          inspection: 'uninspected',
          source: { path: 'updated.pptx' },
          sizeBytes: 4048,
        },
      ],
    },
  ];
  const ctx = {
    signal: new AbortController().signal,
    async readEvidence(refs: string[], opts: unknown) {
      assert.deepEqual(refs, ['train']);
      assert.deepEqual(opts, { format: 'files', view: 'execution' });
      return {
        measurements: [
          {
            measurementRef: 'train',
            entries,
            items: [
              { id: 'task/1', evaluation: { checks: ['private grade'] } },
            ],
          },
        ],
        files,
      };
    },
  } as unknown as RuntimeContext;
  const traces = await trainingTraces(ctx, ['train'], ['task/1', 'task/2'], {
    maxBytes: 3300,
    maxEvents: 2,
  });
  const a = traces[0]!;
  assert.equal(a.audit.components[0]!.triggered, 1);
  assert.equal(a.audit.components[0]!.loaded, 1);
  assert.equal(a.audit.components[0]!.error_fallback, 1);
  assert.equal(a.audit.malformed, 1);
  assert.equal(a.audit.truncated, true);
  const audit = a.files['runtime-events.jsonl']!;
  assert.ok(audit.sourceTruncated && audit.excerpted);
  assert.equal(audit.spans.length, 2);
  assert.equal(
    resolveCitation([a], {
      rollout: 1,
      path: 'runtime-events.jsonl',
      line: 5,
      quote: '"deny"',
    }).callId,
    'edit-slide',
  );
  const timeline = a.files['trajectory.jsonl']!;
  assert.ok(timeline.excerpted);
  assert.equal(timeline.sourceTruncated, false);
  const projected = JSON.stringify(a);
  assert.doesNotMatch(
    projected,
    /private thought|private grade|cropped middle|\[truncated\]/,
  );
  const archived = resolveCitation([a], {
    rollout: 1,
    path: 'trajectory.jsonl',
    line: 1,
    quote: 'Workbook preview',
  });
  assert.equal(archived.seq, 20);
  assert.equal(archived.archivedPreview, true);
  assert.equal(archived.originalToolResultBytes, 9904);
  assert.equal(archived.sourcePointer, '/files/0');
  const attachment = resolveCitation([a], {
    rollout: 1,
    path: 'tool-outputs/workbook-archive.txt',
    line: 1,
    quote: 'M-407 and DEC-044',
  });
  assert.equal(attachment.callId, archived.callId);
  assert.equal(archived.attachmentPath, attachment.path);
  assert.equal(attachment.seq, 20);
  assert.equal(attachment.archivedPreview, null);
  assert.equal(
    a.files['tool-outputs/workbook-archive.txt']!.spans[0]!.text,
    files.c,
  );
  assert.equal(a.files['record-2.txt']!.spans[0]!.text, files.d);
  assert.equal(a.files['delivery/updated.pptx']!.inspection, 'uninspected');
  const edit = resolveCitation([a], {
    rollout: 1,
    path: 'trajectory.jsonl',
    line: 4,
    quote: 'M-407 and DEC-044',
  });
  assert.equal(edit.seq, 84);
  assert.throws(
    () =>
      resolveCitation([a], {
        rollout: 1,
        path: 'trajectory.jsonl',
        line: 3,
        quote: 'cropped middle',
      }),
    /Quote must match/,
  );
  assert.throws(
    () =>
      resolveCitation([a], {
        rollout: 1,
        path: 'trajectory.jsonl',
        line: 1,
        quote: 'M-407',
      }),
    /Quote must match/,
  );
  assert.ok(
    Object.values(a.files)
      .flatMap((file) => file.spans)
      .reduce((n, span) => n + Buffer.byteLength(span.text), 0) <= 3300,
  );
  assert.equal(traces[1]!.audit.available, false);
  const expectations = [
    {
      changeId: 'A',
      description: 'Read the source row',
      expectedBehavior: 'Read the workbook before editing the slide',
      patternIds: ['P'],
      priorPatterns: [{ patternId: 'P', mechanism: 'Unchecked source row' }],
    },
  ];
  const executions = [a, { ...a, measurementRef: 'train-2' }];
  const checks = [
    {
      changeId: 'A',
      rollouts: [1, 2].map((rollout) => {
        const quote = {
          rollout,
          path: 'tool-outputs/workbook-archive.txt',
          line: 1,
          quote: 'M-407',
        };
        return {
          rollout,
          expectedBehaviorStatus: 'observed' as const,
          originalIssueRecurred: 'no' as const,
          behaviorEvidence: [quote],
          issueEvidence: [quote],
          limitations: [],
        };
      }),
    },
  ];
  const [verified] = resolveBehaviorChecks(executions, expectations, checks);
  assert.equal(verified!.expectedBehaviorStatus, 'observed_all');
  assert.equal(verified!.originalIssueRecurred, 'no');
  assert.deepEqual(verified!.observedRollouts, [1, 2]);
  const [first, second] = checks[0]!.rollouts;
  assert.throws(
    () =>
      resolveBehaviorChecks(executions, expectations, [
        {
          changeId: 'A',
          // The quote exists in both traces.
          rollouts: [
            first!,
            { ...second!, behaviorEvidence: first!.behaviorEvidence },
          ],
        },
      ]),
    /must be from its own rollout/,
  );
  assert.throws(
    () =>
      resolveBehaviorChecks(executions, expectations, [
        {
          changeId: 'A',
          rollouts: [first!, { ...second!, issueEvidence: [] }],
        },
      ]),
    /claims require evidence/,
  );
  const [limited] = resolveBehaviorChecks(executions, expectations, [
    {
      changeId: 'A',
      rollouts: [
        first!,
        {
          ...second!,
          expectedBehaviorStatus: 'unknown',
          originalIssueRecurred: 'unknown',
          behaviorEvidence: [],
          issueEvidence: [],
          limitations: ['The delivery was not captured.'],
        },
      ],
    },
  ]);
  assert.equal(limited!.expectedBehaviorStatus, 'observed_partial');
  assert.equal(limited!.originalIssueRecurred, 'unknown');
  const state = {
    current: { candidateRef: 'c', trainRefs: ['train'] },
  } as LedgerState;
  for (const other of ['val', 'test'])
    assert.throws(
      () => assertTraining(state, 'c', [other]),
      /training measurements/,
    );
});
