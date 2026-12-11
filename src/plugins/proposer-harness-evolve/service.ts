import {
  OperationRejectedError,
  harnessDeliveryManifestSchema,
  harnessPatternsSchema,
  type HarnessPatterns,
  type HarnessProposerInput,
  type HarnessProposerOutput,
  type JsonObject,
  type OperationDefinition,
} from '../../contracts/index.js';
import { parseConfig } from '../../shared/schema.js';
import {
  loadAgentPrompt,
  readFileEdit,
} from '../shared/agent-editing/index.js';
import { renderTaskMessage } from '../shared/agent-editing/task-message.js';
import { prepareAgentProject } from '../shared/agent-editing/project.js';
import { agentEditorDoctorRules } from '../shared/agent-editing/doctor.js';
import { commitEdit } from '../shared/agent-editing/commit.js';
import {
  assertTraining,
  readLedger,
  ledgerSummary,
} from '../shared/harness-evolve/state.js';
import { projectJson } from '../shared/harness-evolve/project.js';
import {
  diagnosisSchema,
  type HarnessDiagnosis,
} from '../shared/harness-evolve/diagnosis.js';
import { proposalAttribution, proposalEvidence } from './context.js';
import { validateDelivery } from './delivery.js';
import type { Config } from './schema.js';

export const createProposer: OperationDefinition<
  HarnessProposerInput,
  HarnessProposerOutput,
  Config
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', (ctx) =>
    agentEditorDoctorRules<Config>(ctx, (c) =>
      (c.subagents ?? []).map((role, i) => ({
        role,
        promptField: 'subagents.' + i + '.prompt',
      })),
    ),
  );
  return {
    async execute(input, ctx) {
      const state = await readLedger(ctx, input.ledgerStateRef);
      assertTraining(state, input.parent, input.evidenceRefs);
      if (
        input.attributionReportRef !== state.lastReportRef ||
        JSON.stringify(input.sources.map((s) => s.candidateRef)) !==
          JSON.stringify(
            state.previousCandidateRef ? [state.previousCandidateRef] : [],
          )
      )
        throw new Error('Prior report or source does not match ledger');
      const parent = await ctx.readCandidate(input.parent);
      const patterns = parseConfig<HarnessPatterns>(
        harnessPatternsSchema,
        await ctx.artifacts.readJson(input.patternsRef),
        'patterns',
      );
      const diagnosis = parseConfig<HarnessDiagnosis>(
        diagnosisSchema,
        await ctx.artifacts.readJson(input.diagnosisRef),
        'execution diagnosis',
      );
      if (
        diagnosis.experimentId !== ctx.experimentId ||
        diagnosis.candidateRef !== parent.ref ||
        diagnosis.round !== state.round + 1 ||
        patterns.experimentId !== diagnosis.experimentId ||
        patterns.candidateRef !== diagnosis.candidateRef ||
        patterns.round !== diagnosis.round
      )
        throw new Error('Diagnosis belongs to another candidate or round');
      const dirs: Record<string, string> = {
        'delivery/candidate': parent.artifactRef,
      };
      if (state.previousCandidateRef)
        dirs['sources/0'] = (
          await ctx.readCandidate(state.previousCandidateRef)
        ).artifactRef;
      const files: JsonObject = {
        ...proposalEvidence(diagnosis, patterns, state, input.evidenceRefs),
        'delivery/change-manifest.json': projectJson({ changes: [] }),
        'context/patterns.json': projectJson(patterns),
        'context/attribution-report.json': projectJson(
          await proposalAttribution(ctx, state, diagnosis),
        ),
        'context/ledger-summary.json': projectJson(ledgerSummary(state)),
        'context/manifest-schema.json': projectJson(
          harnessDeliveryManifestSchema,
        ),
        'context/input.json': projectJson({
          target: (await ctx.applicationMetadata()).target,
          parent: parent.ref,
          round: patterns.round,
          sources: input.sources.map((s, i) => ({
            ...s,
            path: 'sources/' + i,
          })),
          editConstraints: input.editConstraints ?? {},
          supportedComponents: config.supportedComponents,
          trainTaskIds: state.trainTaskIds,
          requireCrossTaskPattern: config.requireCrossTaskPattern ?? false,
        }),
      };
      const cwd = await prepareAgentProject(
        ctx,
        await loadAgentPrompt(config),
        files,
        config.skills ?? [],
        config.subagents ?? [],
        dirs,
      );
      const message = await renderTaskMessage(
        ctx,
        config.messageTemplates,
        input.goal,
        {
          goal: input.goal,
          inputPath: 'context/input.json',
          evidencePath: 'context/patterns.json',
        },
      );
      const checked = new Map<
        string,
        Awaited<ReturnType<typeof validateDelivery>>
      >();
      const validate = (ref: string, signal: AbortSignal) =>
        validateDelivery(
          ctx.extend({ signal }),
          ref,
          parent,
          state,
          patterns,
          config,
          input.editConstraints,
        );
      const result = await ctx.invokeAgent(
        config.agentRef ?? 'agent.default',
        { cwd, message, capture: ['delivery'] },
        {
          async validateFile(path, ref, signal) {
            if (path !== 'delivery') throw new Error('Unexpected capture path');
            checked.set(ref, await validate(ref, signal));
          },
        },
      );
      const snapshot = await readFileEdit(result, ctx);
      const item = snapshot.items[0];
      if (snapshot.items.length !== 1 || !item)
        throw new Error('Expected one delivery snapshot');
      if ('error' in item) throw new OperationRejectedError(item.error);
      const { candidateArtifactRef, manifest } =
        checked.get(item.artifactRef) ??
        (await validate(item.artifactRef, ctx.signal));
      const committed = await commitEdit(
        ctx,
        parent,
        snapshot.ref,
        0,
        { artifactRef: candidateArtifactRef },
        input.editConstraints,
      );
      if (committed.status === 'no-change')
        return {
          status: 'no-change',
          candidateRef: parent.ref,
          diffRef: null,
          manifestRef: null,
        };
      const manifestRef = await ctx.artifacts.putJson({
        parentCandidateRef: parent.ref,
        candidateRef: committed.candidateRef,
        changes: manifest.changes,
      });
      return {
        status: 'created',
        candidateRef: committed.candidateRef,
        diffRef: committed.diffRef,
        manifestRef,
      };
    },
    async dispose() {},
  };
};
