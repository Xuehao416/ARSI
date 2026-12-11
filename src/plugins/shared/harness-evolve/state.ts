import {
  harnessManifestSchema,
  type HarnessChange,
  type HarnessManifest,
  type RuntimeContext,
} from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';
import { parseConfig } from '../../../shared/schema.js';
import type { SplitResult } from './measurements.js';

export type HistoryEntry = {
  round: number;
  candidateRef: string;
  parentCandidateRef: string | null;
  manifestRef: string | null;
  reportRef: string | null;
  trainingGradesRef?: string;
  bestDecision: string;
  trainRefs: string[];
  validationRef: string | null;
};
export type LedgerState = {
  kind: 'harness-evolve-ledger';
  experimentId: string;
  baselineCandidateRef: string;
  trainTaskIds: string[];
  validationTaskIds: string[];
  k: number;
  metric: string;
  round: number;
  current: SplitResult | null;
  previousCandidateRef: string | null;
  best: SplitResult | null;
  history: HistoryEntry[];
  changes: HarnessChange[];
  lastReportRef: string | null;
};
export async function readLedger(
  ctx: RuntimeContext,
  ref: string,
): Promise<LedgerState> {
  const value = object(await ctx.artifacts.readJson(ref));
  if (
    value.kind !== 'harness-evolve-ledger' ||
    value.experimentId !== ctx.experimentId ||
    !Array.isArray(value.history) ||
    !Array.isArray(value.trainTaskIds)
  )
    throw new Error('Invalid ledger state for this experiment');
  return value as LedgerState;
}
export function assertTraining(
  state: LedgerState,
  ref: string,
  refs: string[],
) {
  if (
    !state.current ||
    state.current.candidateRef !== ref ||
    JSON.stringify(state.current.trainRefs) !== JSON.stringify(refs)
  )
    throw new Error(
      'Only the current candidate and its recorded training measurements are authorized',
    );
  return state.current;
}
export function ledgerSummary(state: LedgerState) {
  return {
    round: state.round,
    currentCandidateRef:
      state.current?.candidateRef ?? state.baselineCandidateRef,
    previousCandidateRef: state.previousCandidateRef,
    history: state.history.map(
      ({ round, candidateRef, parentCandidateRef }) => ({
        round,
        candidateRef,
        parentCandidateRef,
      }),
    ),
    changes: state.changes,
  };
}
export async function readManifest(
  ctx: RuntimeContext,
  ref: string,
  parent: string,
  candidate: string,
) {
  const data = object(await ctx.artifacts.readJson(ref));
  if (data.parentCandidateRef !== parent || data.candidateRef !== candidate)
    throw new Error('Change manifest belongs to a different edit');
  return parseConfig<HarnessManifest>(
    harnessManifestSchema,
    { changes: data.changes },
    'change manifest',
  );
}
export function validateChangeHistory(
  changes: HarnessChange[],
  state: LedgerState,
): void {
  const ids = new Set(state.changes.map((c) => c.changeId));
  for (const change of changes) {
    if (ids.has(change.changeId))
      throw new Error('Duplicate changeId ' + change.changeId);
    ids.add(change.changeId);
    if (
      change.action === 'revert' &&
      !state.changes.some((c) => c.changeId === change.revertsChangeId)
    )
      throw new Error('Unknown revertsChangeId ' + change.revertsChangeId);
    if (
      [...change.expectedFixes, ...change.riskTasks].some(
        (t) => !state.trainTaskIds.includes(t),
      )
    )
      throw new Error('Expected fixes and risks must use training task IDs');
  }
}
