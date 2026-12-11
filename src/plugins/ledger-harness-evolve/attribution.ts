import type { HarnessChange } from '../../contracts/index.js';
import type { TaskAudit } from '../shared/harness-evolve/evidence.js';
import type {
  SplitResult,
  TaskScore,
} from '../shared/harness-evolve/measurements.js';
import {
  checkEvidenceScopes,
  type CheckScope,
  type OutcomeSignal,
  type TrainingTaskOutcome,
} from '../shared/harness-evolve/reconciliation.js';

function observedFailures(split: SplitResult, taskIndex: number) {
  const ids = new Set<string>();
  let observed = false;
  let complete = true;
  for (const run of split.trainingRuns ?? []) {
    const grade = run.tasks[taskIndex]?.grade;
    if (grade?.failedCheckIds) {
      observed = true;
      for (const id of grade.failedCheckIds) ids.add(id);
    }
    complete &&=
      grade?.checksComplete === true && grade.failedCheckIds !== null;
  }
  return observed ? { ids, complete } : null;
}

function compareChecks(
  previous: SplitResult,
  current: SplitResult,
  taskIndex: number,
  passComparable: boolean,
) {
  const before = passComparable ? observedFailures(previous, taskIndex) : null;
  const after = passComparable ? observedFailures(current, taskIndex) : null;
  const complete = before?.complete === true && after?.complete === true;
  const checkScope: CheckScope = complete
    ? 'complete'
    : before || after
      ? 'incomplete'
      : 'unavailable';
  return {
    checkScope,
    observedFailedCheckChanges:
      before && after
        ? {
            newlyObserved: [...after.ids]
              .filter((id) => !before.ids.has(id))
              .sort(),
            previouslyObservedOnly: [...before.ids]
              .filter((id) => !after.ids.has(id))
              .sort(),
            complete,
          }
        : null,
  };
}

// Apply the unit-interval deadband with a tolerance for subtraction rounding.
const scoreEpsilon = 0.03 - 1e-12;

function compareScores(
  before: TaskScore,
  after: TaskScore,
  passComparable: boolean,
): { scoreDelta: number | null; scoreSignal: OutcomeSignal } {
  if (
    !passComparable ||
    !before.scoreComparable ||
    !after.scoreComparable ||
    !before.scoreKey ||
    before.scoreKey !== after.scoreKey ||
    before.meanScore == null ||
    after.meanScore == null ||
    before.minScore == null ||
    after.minScore == null
  )
    return { scoreDelta: null, scoreSignal: 'unknown' };

  const scoreDelta = after.meanScore - before.meanScore;
  if (!Number.isFinite(scoreDelta))
    return { scoreDelta: null, scoreSignal: 'unknown' };
  const onUnitInterval = (score: number | null) =>
    score !== null && score >= 0 && score <= 1;
  if (
    !before.continuousScores?.every(onUnitInterval) ||
    !after.continuousScores?.every(onUnitInterval)
  )
    return { scoreDelta, scoreSignal: 'unknown' };

  const minDelta = after.minScore - before.minScore;
  if (scoreDelta >= scoreEpsilon)
    return {
      scoreDelta,
      scoreSignal: minDelta <= -scoreEpsilon ? 'unknown' : 'partial_progress',
    };
  if (scoreDelta <= -scoreEpsilon)
    return {
      scoreDelta,
      scoreSignal: minDelta >= scoreEpsilon ? 'unknown' : 'partial_regression',
    };
  return { scoreDelta, scoreSignal: 'unchanged' };
}

export function compareTraining(previous: SplitResult, current: SplitResult) {
  const tasks = current.scores.map((score, i) => {
    const before = previous.scores[i]!;
    const delta =
      before.taskId === score.taskId &&
      before.valid === score.valid &&
      before.key &&
      before.key === score.key
        ? score.passCount - before.passCount
        : null;
    const { scoreDelta, scoreSignal } = compareScores(
      before,
      score,
      delta !== null,
    );
    const outcomeSignal: OutcomeSignal =
      delta !== null && delta > 0
        ? 'pass_improved'
        : delta !== null && delta < 0
          ? 'pass_regressed'
          : scoreSignal;
    return {
      taskId: score.taskId,
      previousValid: before.valid,
      previousPassCount: before.passCount,
      valid: score.valid,
      passCount: score.passCount,
      delta,
      scoreDelta,
      outcomeSignal,
      ...compareChecks(previous, current, i, delta !== null),
    };
  });
  const tasksWithSignal = (signal: OutcomeSignal) =>
    tasks
      .filter((task) => task.outcomeSignal === signal)
      .map((task) => task.taskId);
  const improvedTasks = tasksWithSignal('pass_improved');
  const regressedTasks = tasksWithSignal('pass_regressed');
  const partialProgressTasks = tasksWithSignal('partial_progress');
  const partialRegressionTasks = tasksWithSignal('partial_regression');
  const unknownTasks = tasks
    .filter((t) => t.delta === null)
    .map((t) => t.taskId);
  const outcome = improvedTasks.length
    ? regressedTasks.length
      ? 'MIXED'
      : 'IMPROVED'
    : regressedTasks.length
      ? 'REGRESSED'
      : unknownTasks.length === tasks.length
        ? 'UNKNOWN'
        : 'UNCHANGED';
  return {
    outcome,
    tasks,
    improvedTasks,
    regressedTasks,
    partialProgressTasks,
    partialRegressionTasks,
    unknownTasks,
    netDelta: improvedTasks.length - regressedTasks.length,
  };
}

export function attribute(
  changes: HarnessChange[],
  outcome: ReturnType<typeof compareTraining>,
  audits: TaskAudit[],
) {
  const perChange = changes.map((change) => {
    const supportingEvidence: string[] = [],
      opposingEvidence: string[] = [];
    const improvements = change.expectedFixes.filter((id) =>
      outcome.improvedTasks.includes(id),
    );
    const risks = change.riskTasks.filter((id) =>
      outcome.regressedTasks.includes(id),
    );
    const relevantTasks = new Set([
      ...change.expectedFixes,
      ...change.riskTasks,
    ]);
    const taskOutcomes: TrainingTaskOutcome[] = outcome.tasks
      .filter((task) => relevantTasks.has(task.taskId))
      .map((task) => ({
        taskId: task.taskId,
        outcomeSignal: task.outcomeSignal,
        passCountChanged: task.delta === null ? null : task.delta !== 0,
        evidenceScope: checkEvidenceScopes[task.checkScope],
      }));
    const partialProgress = change.expectedFixes.filter((id) =>
      outcome.partialProgressTasks.includes(id),
    );
    for (const id of improvements)
      supportingEvidence.push('Expected training task improved: ' + id);
    for (const id of partialProgress)
      supportingEvidence.push(
        'Expected training task made partial progress: ' + id,
      );
    for (const id of risks)
      opposingEvidence.push('Declared risk task regressed: ' + id);
    for (const id of outcome.partialRegressionTasks)
      if (relevantTasks.has(id))
        opposingEvidence.push('Training task partially regressed: ' + id);
    let fired = false,
      failed = false;
    for (const audit of audits) {
      if (
        !change.expectedFixes.includes(audit.taskId) &&
        !change.riskTasks.includes(audit.taskId)
      )
        continue;
      for (const c of audit.components) {
        if (
          !change.componentIds.includes(c.componentId) &&
          !(
            c.path &&
            change.files.some(
              (path) => path === c.path || path.endsWith('/' + c.path),
            )
          )
        )
          continue;
        const label = [audit.taskId, audit.measurementRef, c.componentId].join(
          ' / ',
        );
        if (c.load_error || c.error_fallback || c.error) {
          opposingEvidence.push('Component error or fallback: ' + label);
          failed = true;
        } else if (c.triggered) {
          supportingEvidence.push('Component triggered: ' + label);
          fired = true;
        } else if (c.loaded && !audit.truncated && !audit.malformed) {
          opposingEvidence.push(
            'Component loaded without observed trigger: ' + label,
          );
        }
      }
    }
    const support = improvements.length > 0 || partialProgress.length > 0,
      opposition = opposingEvidence.length > 0;
    const instrumented =
      change.componentIds.length > 0 ||
      audits.some((a) =>
        a.components.some(
          (c) =>
            c.path &&
            change.files.some((p) => p === c.path || p.endsWith('/' + c.path)),
        ),
      );
    const conclusion =
      support && opposition
        ? 'CONFLICTING'
        : risks.length || failed
          ? 'SUSPECTED_HARMFUL'
          : improvements.length > 0 &&
              improvements.length === change.expectedFixes.length &&
              (!instrumented || fired)
            ? 'SUPPORTED'
            : support || fired
              ? 'PARTIALLY_SUPPORTED'
              : 'UNSUPPORTED';
    const recommendation =
      conclusion === 'SUSPECTED_HARMFUL'
        ? 'Consider reverting this change in the next edit.'
        : conclusion === 'SUPPORTED'
          ? 'Retain and monitor.'
          : 'Review the evidence or measure an isolated change.';
    return {
      changeId: change.changeId,
      change,
      supportingEvidence,
      opposingEvidence,
      taskOutcomes,
      conclusion,
      recommendation,
    };
  });
  return {
    perChange,
    unattributedRegressions: outcome.regressedTasks.filter(
      (id) => !changes.some((c) => c.riskTasks.includes(id)),
    ),
    caveat:
      'Adjacent candidates measure the combined edit. Isolated evaluations are needed to establish individual causal effects.',
  };
}
export function selectBest(best: SplitResult, next: SplitResult) {
  if (!next.selection || !best.selection)
    return { best, reason: 'missing valid score' };
  if (next.selection.key !== best.selection.key)
    return { best, reason: 'incomparable conditions' };
  if (next.selection.value <= best.selection.value)
    return {
      best,
      reason:
        next.selection.value === best.selection.value ? 'tie' : 'lower score',
    };
  return { best: next, reason: 'strict improvement' };
}
