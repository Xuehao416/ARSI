import type { RuntimeContext } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';

type GradeDetails = {
  attemptId: string | null;
  score: number | null;
  scoreKey: string | null;
  failedCheckIds: string[] | null;
  checksComplete: boolean;
};
export type TaskResult = {
  taskId: string;
  passed: boolean | null;
  comparisonKey: string | null;
  grade: GradeDetails | null;
};
export type MeasurementRun = {
  ref: string;
  tasks: TaskResult[];
  metric: { value: number; key: string } | null;
};
function gradeDetails(
  item: Record<string, unknown>,
  feedback: ReturnType<typeof object>,
): GradeDetails {
  const score = object(object(item.metrics ?? {}).score ?? {});
  const value = object(score.value ?? {});
  const numericScore =
    score.status === 'available' &&
    value.kind === 'scalar' &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value)
      ? value.value
      : null;
  const checks = Array.isArray(feedback.checks)
    ? feedback.checks.map((check) => object(check))
    : [];
  const checksComplete =
    feedback.checksComplete === true && feedback.truncated !== true;
  return {
    attemptId:
      typeof feedback.attemptId === 'string' ? feedback.attemptId : null,
    score: numericScore,
    scoreKey:
      numericScore !== null && typeof score.definitionRef === 'string'
        ? JSON.stringify([score.definitionRef, feedback.primaryReward ?? null])
        : null,
    failedCheckIds:
      checks.length || checksComplete
        ? [
            ...new Set(
              checks.flatMap((check) =>
                check.status === 'fail' && typeof check.id === 'string'
                  ? [check.id]
                  : [],
              ),
            ),
          ].sort()
        : null,
    checksComplete,
  };
}
export async function readRun(
  ctx: RuntimeContext,
  ref: string,
  candidateRef: string,
  taskIds: string[],
  metric: string,
): Promise<MeasurementRun> {
  const m = await ctx.readMeasurement(ref);
  if (m.candidateRef !== candidateRef)
    throw new Error('Measurement belongs to another candidate: ' + ref);
  const catalog = object(await ctx.artifacts.readJson(string(m.itemsRef)));
  if (!Array.isArray(catalog.items))
    throw new Error('Missing Measurement items');
  const items = catalog.items.map((i) => object(i));
  const ids = new Set(taskIds);
  if (
    items.some((i) => !ids.has(String(i.id))) ||
    new Set(items.map((i) => i.id)).size !== items.length
  )
    throw new Error(
      'Measurement contains unexpected or duplicate task IDs: ' + ref,
    );
  const tasks: TaskResult[] = [];
  for (const taskId of taskIds) {
    const item = items.find((i) => i.id === taskId);
    let passed: boolean | null = null;
    let comparisonKey: string | null = null;
    let grade: GradeDetails | null = null;
    if (
      m.status === 'succeeded' &&
      item?.status === 'succeeded' &&
      item.coverage === 'complete' &&
      item.evaluation
    ) {
      const feedback = object(
        await ctx.artifacts.readJson(
          string(object(item.evaluation).artifactRef),
        ),
      );
      if (feedback.itemId === taskId && feedback.scoreStatus === 'valid') {
        grade = gradeDetails(item, feedback);
        if (typeof feedback.passed === 'boolean') {
          passed = feedback.passed;
          if (
            typeof item.comparisonKey === 'string' &&
            typeof m.comparisonKey === 'string'
          )
            comparisonKey = JSON.stringify([
              m.comparisonKey,
              item.comparisonKey,
              feedback.passThreshold ?? null,
            ]);
        }
      }
    }
    tasks.push({ taskId, passed, comparisonKey, grade });
  }
  const field = object(object(m.metrics ?? {})[metric] ?? {});
  const value = object(field.value ?? {});
  const usable =
    m.status === 'succeeded' &&
    m.coverage === 'complete' &&
    tasks.every((t) => t.passed !== null && t.comparisonKey !== null) &&
    typeof m.comparisonKey === 'string' &&
    field.status === 'available' &&
    typeof field.definitionRef === 'string' &&
    value.kind === 'scalar' &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value);
  return {
    ref,
    tasks,
    metric: usable
      ? {
          value: Number(value.value),
          key: JSON.stringify([
            m.comparisonKey,
            field.definitionRef,
            tasks.map((t) => t.comparisonKey),
          ]),
        }
      : null,
  };
}
export type TaskScore = {
  taskId: string;
  valid: number;
  passCount: number;
  key: string | null;
  // Older ledger snapshots have only the whole-task fields.
  continuousScores?: (number | null)[];
  meanScore?: number | null;
  minScore?: number | null;
  scoreComparable?: boolean;
  scoreKey?: string | null;
};
export function aggregateRuns(
  runs: MeasurementRun[],
  taskIds: string[],
): TaskScore[] {
  return taskIds.map((taskId, index) => {
    const values = runs.map((r) => r.tasks[index]);
    const valid = values.filter((v) => v && v.passed !== null);
    const keys = new Set(valid.map((v) => v.comparisonKey));
    const key =
      valid.length === runs.length && keys.size === 1
        ? (valid[0]?.comparisonKey ?? null)
        : null;
    const continuousScores = values.map((v) => v?.grade?.score ?? null);
    const finiteScores = continuousScores.filter(
      (score): score is number => score !== null && Number.isFinite(score),
    );
    const scoreKeys = new Set(values.map((v) => v?.grade?.scoreKey ?? null));
    const scoreKey =
      key && finiteScores.length === values.length && scoreKeys.size === 1
        ? (values[0]?.grade?.scoreKey ?? null)
        : null;
    return {
      taskId,
      valid: valid.length,
      passCount: valid.filter((v) => v.passed).length,
      key,
      continuousScores,
      scoreComparable: scoreKey !== null,
      scoreKey,
      meanScore: scoreKey
        ? finiteScores.reduce(
            (mean, score) => mean + score / finiteScores.length,
            0,
          )
        : null,
      minScore: scoreKey ? Math.min(...finiteScores) : null,
    };
  });
}
export type SplitResult = {
  candidateRef: string;
  trainRefs: string[];
  validationRef: string | null;
  scores: TaskScore[];
  trainingRuns?: Pick<MeasurementRun, 'ref' | 'tasks'>[];
  selection: { value: number; key: string } | null;
};
export async function measureSplit(
  ctx: RuntimeContext,
  candidateRef: string,
  trainRefs: string[],
  validationRef: string | null,
  config: {
    trainTaskIds: string[];
    validationTaskIds: string[];
    k: number;
    metric: string;
  },
): Promise<SplitResult> {
  if (
    trainRefs.length !== config.k ||
    new Set(trainRefs).size !== trainRefs.length
  )
    throw new Error('Expected k distinct training Measurements');
  if (!config.validationTaskIds.length && validationRef !== null)
    throw new Error('Unexpected validation measurement');
  const runs = await Promise.all(
    trainRefs.map((r) =>
      readRun(ctx, r, candidateRef, config.trainTaskIds, config.metric),
    ),
  );
  const scores = aggregateRuns(runs, config.trainTaskIds);
  let selection: SplitResult['selection'] = null;
  if (config.validationTaskIds.length) {
    if (validationRef)
      selection = (
        await readRun(
          ctx,
          validationRef,
          candidateRef,
          config.validationTaskIds,
          config.metric,
        )
      ).metric;
  } else if (scores.every((task) => task.key !== null)) {
    selection = {
      value:
        scores.reduce((sum, t) => sum + t.passCount, 0) /
        (scores.length * config.k),
      key: JSON.stringify(scores.map((t) => [t.taskId, t.key])),
    };
  }
  return {
    candidateRef,
    trainRefs,
    validationRef,
    scores,
    trainingRuns: runs.map(({ ref, tasks }) => ({ ref, tasks })),
    selection,
  };
}
