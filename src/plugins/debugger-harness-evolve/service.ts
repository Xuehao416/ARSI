import { readFile } from 'node:fs/promises';
import {
  harnessPatternsSchema,
  type HarnessChange,
  type HarnessPatterns,
  type HarnessDebuggerInput,
  type HarnessDebuggerOutput,
  type OperationDefinition,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { parseConfig } from '../../shared/schema.js';
import { trainingTraces } from '../shared/harness-evolve/evidence.js';
import {
  assertTraining,
  readLedger,
  readManifest,
} from '../shared/harness-evolve/state.js';
import { diagnoseTasks } from './stage1.js';
import { findPatterns } from './stage2.js';
import { configSchema, type Config } from './schema.js';
export const createDebugger: OperationDefinition<
  HarnessDebuggerInput,
  HarnessDebuggerOutput,
  Config
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', (context) => {
    const c = parseConfig<Config>(configSchema, context.binding.config);
    return [
      {
        id: 'diagnostic-prompts',
        reason: 'Provide both diagnosis prompts.',
        async check(signal) {
          for (const path of [c.stage1Prompt, c.stage2Prompt])
            if (!(await readFile(path, { encoding: 'utf8', signal })).trim())
              return false;
          return true;
        },
      },
    ];
  });
  return {
    async execute(input, ctx) {
      const state = await readLedger(ctx, input.ledgerStateRef);
      const current = assertTraining(
        state,
        input.candidateRef,
        input.measurementRefs,
      );
      const fullyPassedTasks = new Set(
        current.scores
          .filter(
            (task) =>
              task.key !== null &&
              task.valid === state.k &&
              task.passCount === state.k,
          )
          .map((task) => task.taskId),
      );
      if (input.round !== state.round + 1)
        throw new Error('Debugger round does not follow ledger');
      const saved = input.priorPatternsRef
        ? object(await ctx.artifacts.readJson(input.priorPatternsRef))
        : null;
      // Unversioned reports predate the execution-only input boundary.
      const prior =
        saved?.schemaVersion === undefined
          ? null
          : parseConfig<HarnessPatterns>(
              harnessPatternsSchema,
              saved,
              'prior patterns',
            );
      if (
        prior &&
        (prior.round !== state.round ||
          prior.experimentId !== ctx.experimentId ||
          prior.candidateRef !== state.previousCandidateRef)
      )
        throw new Error('Prior patterns belong to another round or candidate');
      let changes: HarnessChange[] = [];
      if (state.round > 0) {
        const last = state.history.at(-1);
        if (
          !last?.manifestRef ||
          last.round !== state.round ||
          last.candidateRef !== input.candidateRef ||
          !last.parentCandidateRef ||
          last.parentCandidateRef !== state.previousCandidateRef
        )
          throw new Error(
            'Previous manifest does not belong to the measured candidate',
          );
        changes = (
          await readManifest(
            ctx,
            last.manifestRef,
            last.parentCandidateRef,
            last.candidateRef,
          )
        ).changes;
      }
      const traces = await trainingTraces(
        ctx,
        input.measurementRefs,
        state.trainTaskIds,
        {
          maxBytes: config.maxTrajectoryBytesPerRollout ?? 163840,
          maxEvents: config.maxAuditEventsPerRollout ?? 200,
        },
      );
      const audits = traces.map((t) => t.audit);
      const opts = { encoding: 'utf8' as const, signal: ctx.signal };
      const tasks = await diagnoseTasks(
        ctx,
        config,
        state.trainTaskIds,
        traces,
        await readFile(config.stage1Prompt, opts),
        { changes, prior, fullyPassedTasks },
      );
      const owner = {
        experimentId: ctx.experimentId,
        candidateRef: input.candidateRef,
        round: input.round,
      };
      const patterns = await findPatterns(
        ctx,
        config,
        state,
        owner,
        tasks,
        audits,
        prior,
        await readFile(config.stage2Prompt, opts),
      );
      const diagnosisRef = await ctx.artifacts.putJson({
        schemaVersion: 'rsi.harness-execution-diagnosis/v1',
        ...owner,
        tasks,
      });
      const patternsRef = await ctx.artifacts.putJson(patterns);
      const telemetryRef = await ctx.artifacts.putJson({
        ...owner,
        rollouts: audits,
        audit_unavailable: audits
          .filter((a) => !a.available)
          .map((a) => ({ taskId: a.taskId, measurementRef: a.measurementRef })),
      });
      return {
        diagnosisRef,
        patternsRef,
        telemetryRef,
        summary:
          tasks.length +
          ' training tasks diagnosed, ' +
          patterns.patterns.length +
          ' patterns reported.',
      };
    },
    async dispose() {},
  };
};
