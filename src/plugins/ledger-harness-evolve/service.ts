import { checkLedger, disjointSplits } from './doctor.js';
import type {
  HarnessLedgerInput,
  HarnessLedgerOutput,
  OperationDefinition,
  RuntimeContext,
} from '../../contracts/index.js';
import { trainingTraces } from '../shared/harness-evolve/evidence.js';
import {
  measureSplit,
  type SplitResult,
} from '../shared/harness-evolve/measurements.js';
import {
  readLedger,
  readManifest,
  validateChangeHistory,
  type LedgerState,
} from '../shared/harness-evolve/state.js';
import { compareTraining, attribute, selectBest } from './attribution.js';
import type { Config } from './schema.js';
async function recordTrainingGrades(
  ctx: RuntimeContext,
  split: SplitResult,
): Promise<string> {
  const count = split.scores.reduce((sum, task) => sum + task.passCount, 0);
  const trials = split.scores.length * split.trainRefs.length;
  return ctx.artifacts.putJson({
    candidateRef: split.candidateRef,
    wholeTaskPassRate:
      trials && split.scores.every((task) => task.key !== null)
        ? count / trials
        : null,
    scores: split.scores,
    rollouts: split.trainingRuns ?? [],
  });
}
export const createLedger: OperationDefinition<
  HarnessLedgerInput,
  HarnessLedgerOutput,
  Config
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', checkLedger);
  return {
    async execute(input, ctx) {
      let state: LedgerState;
      if (input.action === 'initialize') {
        await ctx.readCandidate(input.baselineCandidateRef);
        if (!disjointSplits(input.trainTaskIds, input.validationTaskIds))
          throw new Error('Dataset splits must be disjoint and unique');
        state = {
          kind: 'harness-evolve-ledger',
          experimentId: ctx.experimentId,
          baselineCandidateRef: input.baselineCandidateRef,
          trainTaskIds: input.trainTaskIds,
          validationTaskIds: input.validationTaskIds,
          k: input.k,
          metric: config.metric ?? 'successRate',
          round: 0,
          current: null,
          previousCandidateRef: null,
          best: null,
          changes: [],
          history: [],
          lastReportRef: null,
        };
      } else {
        state = await readLedger(ctx, input.stateRef);
        if (input.action === 'record_baseline') {
          if (
            state.current ||
            input.candidateRef !== state.baselineCandidateRef
          )
            throw new Error('Baseline does not match the initialized ledger');
          const split = await measureSplit(
            ctx,
            input.candidateRef,
            input.trainMeasurementRefs,
            input.validationMeasurementRef,
            state,
          );
          state.current = state.best = split;
          state.history.push({
            round: 0,
            candidateRef: split.candidateRef,
            parentCandidateRef: null,
            manifestRef: null,
            reportRef: null,
            trainingGradesRef: await recordTrainingGrades(ctx, split),
            bestDecision: 'baseline',
            trainRefs: split.trainRefs,
            validationRef: split.validationRef,
          });
        } else if (input.action === 'record_round') {
          const parent = state.current;
          if (
            !parent ||
            !state.best ||
            input.round !== state.round + 1 ||
            parent.candidateRef !== input.parentCandidateRef
          )
            throw new Error('Invalid round or parent');
          const candidate = await ctx.readCandidate(input.candidateRef);
          if (candidate.parentRef !== parent.candidateRef)
            throw new Error('Candidate lineage does not match the ledger');
          const manifest = await readManifest(
            ctx,
            input.manifestRef,
            parent.candidateRef,
            candidate.ref,
          );
          validateChangeHistory(manifest.changes, state);
          const next = await measureSplit(
            ctx,
            candidate.ref,
            input.trainMeasurementRefs,
            input.validationMeasurementRef,
            state,
          );
          const telemetry = (
            await trainingTraces(ctx, next.trainRefs, state.trainTaskIds)
          ).map((t) => t.audit);
          const candidateOutcome = compareTraining(parent, next);
          const report = {
            round: input.round,
            parentCandidateRef: parent.candidateRef,
            candidateRef: candidate.ref,
            candidateOutcome,
            componentTelemetry: telemetry,
            audit_unavailable: telemetry
              .filter((a) => !a.available)
              .map((a) => ({
                taskId: a.taskId,
                measurementRef: a.measurementRef,
              })),
            ...attribute(manifest.changes, candidateOutcome, telemetry),
          };
          const reportRef = await ctx.artifacts.putJson(report);
          const selection = selectBest(state.best, next);
          state.history.push({
            round: input.round,
            candidateRef: candidate.ref,
            parentCandidateRef: parent.candidateRef,
            manifestRef: input.manifestRef,
            reportRef,
            trainingGradesRef: await recordTrainingGrades(ctx, next),
            bestDecision: selection.reason,
            trainRefs: next.trainRefs,
            validationRef: next.validationRef,
          });
          state.current = next;
          state.best = selection.best;
          state.previousCandidateRef = parent.candidateRef;
          state.changes.push(...manifest.changes);
          state.round = input.round;
          state.lastReportRef = reportRef;
        } else if (!state.current || !state.best)
          throw new Error('Cannot finalize an unmeasured baseline');
      }
      const stateRef = await ctx.artifacts.putJson(state);
      return {
        action: input.action,
        stateRef,
        currentCandidateRef:
          state.current?.candidateRef ?? state.baselineCandidateRef,
        bestCandidateRef:
          state.best?.candidateRef ?? state.baselineCandidateRef,
        bestTrainMeasurementRefs: state.best?.trainRefs ?? [],
        bestValidationMeasurementRef: state.best?.validationRef ?? null,
        attributionReportRef: state.lastReportRef,
        ledgerRef: input.action === 'finalize' ? stateRef : null,
      };
    },
    async dispose() {},
  };
};
