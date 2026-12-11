import type { HarnessPatterns, RuntimeContext } from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { parseConfig } from '../../shared/schema.js';
import type { HarnessDiagnosis } from '../shared/harness-evolve/diagnosis.js';
import { evidencePath, projectJson } from '../shared/harness-evolve/project.js';
import {
  changeConclusions,
  reconcileAttribution,
  trainingTaskOutcomeSchema,
  type ReconciledTask,
  type TrainingTaskOutcome,
} from '../shared/harness-evolve/reconciliation.js';
import type { LedgerState } from '../shared/harness-evolve/state.js';

export function proposalEvidence(
  diagnosis: HarnessDiagnosis,
  patterns: HarnessPatterns,
  state: LedgerState,
  measurementRefs: string[],
): Record<string, string> {
  const selected = new Map<string, Set<string>>();
  for (const pattern of patterns.patterns) {
    const tasks = new Set<string>();
    const rollouts = new Set<string>();
    for (const ref of pattern.evidenceRefs) {
      const task = diagnosis.tasks.find(
        (d) => d.taskId === ref.taskId && d.path === ref.path,
      );
      const index = state.trainTaskIds.indexOf(ref.taskId);
      const finding = task?.findings.find(
        (item) => item.findingId === ref.findingId,
      );
      const resolved = pattern.status === 'resolved';
      if (
        !finding ||
        index < 0 ||
        ref.path !== evidencePath(index) ||
        finding.status !== (resolved ? 'refuted' : 'observed') ||
        [...finding.evidence, ...finding.counterEvidence].some(
          (cite) => !measurementRefs.includes(cite.measurementRef),
        )
      )
        throw new Error(
          'Pattern evidence must cite a finding from the current training executions',
        );
      tasks.add(ref.taskId);
      for (const cite of resolved ? finding.counterEvidence : finding.evidence)
        rollouts.add(
          JSON.stringify([ref.taskId, cite.measurementRef, cite.attemptId]),
        );
      let findings = selected.get(ref.path);
      if (!findings) {
        findings = new Set();
        selected.set(ref.path, findings);
      }
      findings.add(ref.findingId);
    }
    if (
      pattern.affectedTaskIds.length !== tasks.size ||
      pattern.affectedTaskIds.some((taskId) => !tasks.has(taskId)) ||
      pattern.frequency !== rollouts.size
    )
      throw new Error(
        'Pattern task coverage and frequency must agree with its evidence',
      );
  }
  return Object.fromEntries(
    diagnosis.tasks.flatMap((task) => {
      const ids = selected.get(task.path);
      const behaviorChecks = task.behaviorChecks ?? [];
      if (!ids && !behaviorChecks.length) return [];
      const index = state.trainTaskIds.indexOf(task.taskId);
      if (
        index < 0 ||
        task.path !== evidencePath(index) ||
        behaviorChecks.some((check) =>
          check.rollouts.some((rollout) =>
            [...rollout.behaviorEvidence, ...rollout.issueEvidence].some(
              (cite) =>
                cite.rollout !== rollout.rollout ||
                !measurementRefs.includes(cite.measurementRef),
            ),
          ),
        )
      )
        throw new Error(
          'Behavior evidence must cite the current task training executions',
        );
      return [
        [
          task.path,
          projectJson({
            taskId: task.taskId,
            path: task.path,
            limitations: task.limitations,
            findings: task.findings.filter((finding) =>
              ids?.has(finding.findingId),
            ),
            behaviorChecks,
          }),
        ],
      ];
    }),
  );
}

export async function proposalAttribution(
  ctx: RuntimeContext,
  state: LedgerState,
  diagnosis: HarnessDiagnosis,
) {
  if (!state.lastReportRef) return null;
  const report = object(await ctx.artifacts.readJson(state.lastReportRef));
  if (
    diagnosis.experimentId !== state.experimentId ||
    diagnosis.round !== state.round + 1 ||
    diagnosis.candidateRef !== state.current?.candidateRef ||
    report.round !== state.round ||
    report.parentCandidateRef !== state.previousCandidateRef ||
    report.candidateRef !== state.current?.candidateRef ||
    !Array.isArray(report.perChange) ||
    !Array.isArray(report.componentTelemetry)
  )
    throw new Error('Invalid previous attribution report');
  const telemetry = report.componentTelemetry.map((audit) => object(audit));
  return {
    round: state.round,
    perChange: report.perChange.map((raw) => {
      const result = object(raw);
      const change = state.changes.find(
        (item) => item.changeId === result.changeId,
      );
      const conclusion = changeConclusions.find(
        (value) => value === result.conclusion,
      );
      if (!change || !conclusion)
        throw new Error(
          'Unknown change or conclusion in the previous attribution report',
        );
      if (
        result.taskOutcomes !== undefined &&
        !Array.isArray(result.taskOutcomes)
      )
        throw new Error(
          'Invalid task outcomes in the previous attribution report',
        );
      const outcomes = new Map(
        (result.taskOutcomes ?? []).map((raw) => {
          const task = parseConfig<TrainingTaskOutcome>(
            trainingTaskOutcomeSchema,
            raw,
            'prior training task outcome',
          );
          return [task.taskId, task] as const;
        }),
      );
      const tasks: ReconciledTask[] = state.trainTaskIds
        .filter(
          (taskId) =>
            change.expectedFixes.includes(taskId) ||
            change.riskTasks.includes(taskId),
        )
        .map((taskId) => {
          const task = diagnosis.tasks.find((item) => item.taskId === taskId);
          const check = task?.behaviorChecks?.find(
            (item) => item.changeId === change.changeId,
          );
          const outcome = outcomes.get(taskId) ?? {
            taskId,
            outcomeSignal: 'unknown',
            passCountChanged: null,
            evidenceScope: 'checks_unavailable',
          };
          return {
            ...outcome,
            behaviorVerification:
              check && task
                ? {
                    status: check.expectedBehaviorStatus,
                    observedRollouts:
                      check.observedRollouts.length +
                      '/' +
                      check.rollouts.length,
                    originalIssueRecurred: check.originalIssueRecurred,
                    evidencePaths: check.rollouts.some(
                      (rollout) =>
                        rollout.behaviorEvidence.length ||
                        rollout.issueEvidence.length,
                    )
                      ? [task.path]
                      : [],
                  }
                : null,
          };
        });
      const componentEvidence = telemetry.flatMap((audit) => {
        if (!Array.isArray(audit.components)) return [];
        const components = audit.components
          .map((component) => object(component))
          .filter((component) => {
            const { componentId, path } = component;
            return (
              (typeof componentId === 'string' &&
                change.componentIds.includes(componentId)) ||
              (typeof path === 'string' &&
                path.length > 0 &&
                change.files.some(
                  (file) => file === path || file.endsWith('/' + path),
                ))
            );
          });
        return components.length
          ? [
              {
                taskId: audit.taskId ?? null,
                measurementRef: audit.measurementRef ?? null,
                attemptId: audit.attemptId ?? null,
                truncated: audit.truncated === true,
                malformed:
                  typeof audit.malformed === 'number' ? audit.malformed : null,
                components: components.map((c) => ({
                  componentId: c.componentId ?? null,
                  path: c.path ?? null,
                  loaded: c.loaded ?? null,
                  triggered: c.triggered ?? null,
                  loadError: c.load_error ?? null,
                  errors: c.error ?? null,
                  fallbacks: c.error_fallback ?? null,
                })),
              },
            ]
          : [];
      });
      return {
        changeId: change.changeId,
        files: change.files,
        location: change.location,
        ...reconcileAttribution(
          conclusion,
          tasks,
          change.expectedFixes,
          change.action !== 'revert' && Boolean(change.expectedBehavior),
        ),
        tasks,
        componentEvidence,
      };
    }),
  };
}
