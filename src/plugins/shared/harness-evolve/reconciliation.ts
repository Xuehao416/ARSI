import { harnessText, recordSchema } from '../../../contracts/index.js';
import type { BehaviorCheck } from './diagnosis.js';

export const checkEvidenceScopes = {
  complete: 'checks_complete',
  incomplete: 'checks_incomplete',
  unavailable: 'checks_unavailable',
} as const;
export type CheckScope = keyof typeof checkEvidenceScopes;

const outcomeSignals = [
  'pass_improved',
  'partial_progress',
  'unchanged',
  'partial_regression',
  'pass_regressed',
  'unknown',
] as const;

export type OutcomeSignal = (typeof outcomeSignals)[number];
export type TrainingTaskOutcome = {
  taskId: string;
  outcomeSignal: OutcomeSignal;
  passCountChanged: boolean | null;
  evidenceScope: (typeof checkEvidenceScopes)[CheckScope];
};

export const trainingTaskOutcomeSchema = recordSchema({
  taskId: harnessText,
  outcomeSignal: { enum: [...outcomeSignals] },
  passCountChanged: { type: ['boolean', 'null'] },
  evidenceScope: { enum: Object.values(checkEvidenceScopes) },
});

export const changeConclusions = [
  'SUPPORTED',
  'PARTIALLY_SUPPORTED',
  'CONFLICTING',
  'SUSPECTED_HARMFUL',
  'UNSUPPORTED',
] as const;
type ChangeConclusion = (typeof changeConclusions)[number];

export type BehaviorVerification = Pick<
  BehaviorCheck,
  'originalIssueRecurred'
> & {
  status: BehaviorCheck['expectedBehaviorStatus'];
  observedRollouts: string;
  evidencePaths: string[];
};
export type ReconciledTask = TrainingTaskOutcome & {
  behaviorVerification: BehaviorVerification | null;
};

const outcomeSummaries: Record<OutcomeSignal, string> = {
  pass_improved: 'had more whole-task passes',
  partial_progress:
    'made partial measured progress with the same whole-task pass count',
  unchanged: 'had no material measured change',
  partial_regression: 'had a partial measured regression',
  pass_regressed: 'had fewer whole-task passes',
  unknown:
    'has insufficient or conflicting measurements for a directional result',
};
const issueSummaries: Record<BehaviorCheck['originalIssueRecurred'], string> = {
  yes: 'The original issue recurred.',
  partial: 'The original issue recurred in some rollouts.',
  no: 'The original issue was checked and did not recur.',
  unknown: 'Recurrence could not be determined.',
};

function taskSummary(task: ReconciledTask): string {
  const measured =
    task.taskId + ' ' + outcomeSummaries[task.outcomeSignal] + '.';
  const behavior = task.behaviorVerification;
  if (!behavior) return measured;
  const verified =
    behavior.status === 'unknown'
      ? 'The expected behavior could not be verified.'
      : behavior.status === 'not_observed'
        ? 'The applicable scenario ran without the expected behavior.'
        : 'The expected behavior was observed in ' +
          behavior.observedRollouts +
          ' rollouts.';
  return [
    measured,
    verified,
    issueSummaries[behavior.originalIssueRecurred],
  ].join(' ');
}

export function reconcileAttribution(
  measured: ChangeConclusion,
  tasks: ReconciledTask[],
  expectedFixes: string[],
  requiresVerification: boolean,
): { conclusion: ChangeConclusion; summary: string } {
  const expected = tasks.filter((task) => expectedFixes.includes(task.taskId));
  const verified = expected.filter(
    (task) =>
      task.behaviorVerification?.status === 'observed_all' &&
      task.behaviorVerification.originalIssueRecurred === 'no',
  );
  const observed = expected.some(
    (task) =>
      task.behaviorVerification?.status === 'observed_all' ||
      task.behaviorVerification?.status === 'observed_partial',
  );
  const opposed = expected.some((task) => {
    const behavior = task.behaviorVerification;
    return (
      behavior?.status === 'not_observed' ||
      behavior?.originalIssueRecurred === 'yes' ||
      behavior?.originalIssueRecurred === 'partial'
    );
  });
  const regressed = tasks.some(
    (task) =>
      task.outcomeSignal === 'pass_regressed' ||
      task.outcomeSignal === 'partial_regression',
  );
  const supported =
    measured === 'SUPPORTED' || measured === 'PARTIALLY_SUPPORTED';
  const harmful = measured === 'SUSPECTED_HARMFUL';
  let conclusion = measured;
  if ((supported || observed) && (opposed || regressed || harmful))
    conclusion = 'CONFLICTING';
  else if (!harmful && measured !== 'CONFLICTING') {
    if (
      measured === 'SUPPORTED' &&
      (!requiresVerification ||
        (expectedFixes.length > 0 && verified.length === expectedFixes.length))
    )
      conclusion = 'SUPPORTED';
    else if (supported || observed) conclusion = 'PARTIALLY_SUPPORTED';
  }
  const summary = tasks.length
    ? tasks.map(taskSummary).join(' ')
    : 'No task-level evidence is available for this change.';
  return { conclusion, summary };
}
