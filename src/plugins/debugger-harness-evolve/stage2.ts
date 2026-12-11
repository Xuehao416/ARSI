import {
  OperationRejectedError,
  harnessList,
  harnessPatternFields,
  recordSchema,
  type HarnessPatterns,
  type HarnessPatternSummary,
  type RuntimeContext,
} from '../../contracts/index.js';
import { report } from './report.js';
import type { Config } from './schema.js';
import { projectJson } from '../shared/harness-evolve/project.js';
import {
  ledgerSummary,
  type LedgerState,
} from '../shared/harness-evolve/state.js';
import type { TaskAudit } from '../shared/harness-evolve/evidence.js';
import type { TaskDiagnosis } from '../shared/harness-evolve/diagnosis.js';

const proposalSchema = recordSchema({
  patterns: {
    type: 'array',
    items: recordSchema({
      ...harnessPatternFields,
      findingIds: harnessList(1),
    }),
  },
  priorityOrder: harnessList(),
});
type Proposal = {
  patterns: (HarnessPatternSummary & { findingIds: string[] })[];
  priorityOrder: string[];
};

export async function findPatterns(
  ctx: RuntimeContext,
  config: Config,
  state: LedgerState,
  owner: Pick<HarnessPatterns, 'experimentId' | 'candidateRef' | 'round'>,
  diagnoses: TaskDiagnosis[],
  audits: TaskAudit[],
  prior: HarnessPatterns | null,
  prompt: string,
): Promise<HarnessPatterns> {
  const input = {
    round: owner.round,
    supportedComponents: config.supportedComponents,
    diagnoses: diagnoses.map(({ taskId, path }) => ({ taskId, path })),
    ledger: ledgerSummary(state),
  };
  const files = Object.fromEntries(
    diagnoses.map((task) => [task.path, projectJson(task)]),
  );
  const findings = new Map(
    diagnoses.flatMap((task) =>
      task.findings.map(
        (finding) => [finding.findingId, { task, finding }] as const,
      ),
    ),
  );
  return report<Proposal, HarnessPatterns>(
    ctx,
    config.agentRef ?? 'agent.default',
    prompt,
    {
      ...files,
      'context/input.json': projectJson(input),
      'context/telemetry.json': projectJson(audits),
      'context/prior-patterns.json': projectJson(prior),
    },
    'Read context/input.json and the referenced diagnoses. Group the findings for round ' +
      owner.round +
      '.',
    proposalSchema,
    (data) => {
      const ids = new Set(data.patterns.map((p) => p.patternId));
      if (
        ids.size !== data.patterns.length ||
        data.priorityOrder.length !== ids.size ||
        data.priorityOrder.some((id) => !ids.has(id))
      )
        throw new OperationRejectedError(
          'Priority order must list each pattern exactly once',
        );
      const patterns = data.patterns.map(({ findingIds, ...pattern }) => {
        if (!config.supportedComponents.includes(pattern.recommendedLayer))
          throw new OperationRejectedError(
            'Unsupported recommendedLayer ' + pattern.recommendedLayer,
          );
        const old = prior?.patterns.find(
          (item) => item.patternId === pattern.patternId,
        );
        if (
          (pattern.status === 'new') === Boolean(old) ||
          (pattern.status === 'regressed' && old?.status !== 'resolved') ||
          (pattern.status === 'persisting' && old?.status === 'resolved')
        )
          throw new OperationRejectedError(
            'Pattern status must agree with its prior-round ID and status',
          );
        const resolved = pattern.status === 'resolved';
        const evidenceRefs = [];
        const tasks = new Set<string>();
        const rollouts = new Set<string>();
        for (const findingId of findingIds) {
          const member = findings.get(findingId);
          if (
            !member ||
            member.finding.status !== (resolved ? 'refuted' : 'observed')
          )
            throw new OperationRejectedError(
              resolved
                ? 'Resolution requires a current refuted finding with counterevidence: ' +
                  findingId
                : 'An active pattern must cite a current observed finding: ' +
                  findingId,
            );
          const { task, finding } = member;
          tasks.add(task.taskId);
          evidenceRefs.push({
            taskId: task.taskId,
            path: task.path,
            findingId,
          });
          for (const cite of resolved
            ? finding.counterEvidence
            : finding.evidence)
            rollouts.add(
              JSON.stringify([
                task.taskId,
                cite.measurementRef,
                cite.attemptId,
              ]),
            );
        }
        if (
          resolved &&
          old?.affectedTaskIds.some((taskId) => !tasks.has(taskId))
        )
          throw new OperationRejectedError(
            'Resolution requires counterevidence for each previously affected task',
          );
        return {
          ...pattern,
          affectedTaskIds: [...tasks],
          frequency: rollouts.size,
          evidenceRefs,
        };
      });
      return {
        schemaVersion: 'rsi.harness-execution-patterns/v1',
        ...owner,
        patterns,
        priorityOrder: data.priorityOrder,
      };
    },
  );
}
