import { buildTrainingFeedback } from '../../src/plugins/evaluator-agentbench/training-feedback.js';
import type { JsonObject, RuntimeContext } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { measurementFixture } from './manager-fixture.js';

export async function harnessMeasurement(
  ctx: RuntimeContext,
  candidateRef: string,
  ids: string[],
  passes: boolean[],
  generation: number,
  scores: (number | undefined)[] = [],
) {
  const base = await measurementFixture(ctx);
  const items: JsonObject[] = [],
    entries: JsonObject[] = [];
  for (const [index, id] of ids.entries()) {
    const feedback = await buildTrainingFeedback(ctx.artifacts, id, {
      key: { attemptId: '1' },
      executionStatus: 'succeeded',
      scoreStatus: 'valid',
      verdict: {
        passed: passes[index]!,
        score:
          scores[index] ??
          (passes[index] ? 1 : generation === 0 ? 0.8522 : 0.8338),
        details: {
          passThreshold: 1,
          evidence: {
            verdicts: [
              {
                item_id: 'private-check-fixture',
                status: passes[index] ? 'pass' : 'fail',
              },
            ],
          },
        },
      },
    });
    const text = (path: string, body: string) => ({
      path,
      mode: 420,
      base64: Buffer.from(body).toString('base64'),
    });
    const files = [
      text(
        'trajectory.jsonl',
        JSON.stringify({
          type: 'observation',
          text:
            'x'.repeat(2100) +
            ' visible tail. Fee 0.715%. ' +
            (id === 'train/partial' && generation > 0
              ? 'Reopened the source row and checked the value. The delivery includes the target object.'
              : 'The target object was omitted.'),
          thinking: 'private thought',
        }),
      ),
    ];
    if (id === 'train/a')
      files.push(
        text(
          'runtime-events.jsonl',
          JSON.stringify({
            event: 'triggered',
            path: 'hooks/observe.js',
            componentId: 'component-' + generation,
          }),
        ),
      );
    const artifactRef = await ctx.artifacts.putJson({
      kind: 'file-tree',
      files,
    });
    const entry = {
      id: id + '/trajectory',
      kind: 'trajectory',
      itemId: id,
      attemptId: '1',
      access: 'execution',
      integrity: 'complete',
      artifactRef,
      mediaType: 'application/json',
      sizeBytes: null,
    };
    entries.push(entry);
    const evidenceIndexRef = await ctx.artifacts.putJson({
      schemaVersion: 'rsi.measurement-evidence/v1',
      entries: [entry],
    });
    items.push({
      id,
      subject: { kind: 'task', id, parameters: null },
      status: 'succeeded',
      coverage: 'complete',
      comparisonKey: 'office',
      metrics: feedback.metrics,
      evaluation: feedback.evaluation,
      details: base.profile!,
      evidenceIndexRef,
    });
  }
  const metric = {
    ...object(object(base.metrics).score),
    value: {
      kind: 'scalar',
      value: passes.filter(Boolean).length / ids.length,
    },
  };
  return ctx.recordMeasurement({
    ...base,
    candidateRef,
    comparisonKey: 'office',
    metrics: { successRate: metric },
    itemsRef: await ctx.artifacts.putJson({
      schemaVersion: 'rsi.measurement-items/v1',
      items,
    }),
    evidenceIndexRef: await ctx.artifacts.putJson({
      schemaVersion: 'rsi.measurement-evidence/v1',
      entries,
    }),
  });
}
