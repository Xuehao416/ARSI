import {
  OperationRejectedError,
  harnessList,
  harnessText,
  nullableHarnessRef,
  recordSchema,
} from '../../../contracts/index.js';
import {
  eventData,
  executionEvent,
  toolAttachmentPath,
  type TrainingTrace,
} from './evidence.js';

const positiveInteger = { type: 'integer', minimum: 1 };
const citationFields = {
  rollout: positiveInteger,
  path: harnessText,
  line: positiveInteger,
  quote: { ...harnessText, maxLength: 500 },
};
type Citation = { rollout: number; path: string; line: number; quote: string };

const excerptFields = {
  ...citationFields,
  measurementRef: harnessText,
  attemptId: nullableHarnessRef,
  sourceArtifactRef: nullableHarnessRef,
  sourcePointer: { type: ['string', 'null'] },
  seq: { type: ['integer', 'null'] },
  callId: nullableHarnessRef,
  attachmentPath: nullableHarnessRef,
  archivedPreview: { type: ['boolean', 'null'] },
  originalToolResultBytes: { type: ['integer', 'null'] },
  archivedToolResultBytes: { type: ['integer', 'null'] },
  sourceTruncated: { type: 'boolean' },
  debuggerExcerpted: { type: 'boolean' },
  excerpt: harnessText,
};
type EvidenceExcerpt = Citation & {
  measurementRef: string;
  attemptId: string | null;
  sourceArtifactRef: string | null;
  sourcePointer: string | null;
  seq: number | null;
  callId: string | null;
  attachmentPath: string | null;
  archivedPreview: boolean | null;
  originalToolResultBytes: number | null;
  archivedToolResultBytes: number | null;
  sourceTruncated: boolean;
  debuggerExcerpted: boolean;
  excerpt: string;
};

const findingFields = {
  status: { enum: ['observed', 'unconfirmed', 'refuted'] },
  publicRequirement: nullableHarnessRef,
  observation: harnessText,
  hypothesis: nullableHarnessRef,
  limitations: harnessList(),
};
type Finding<E> = {
  status: 'observed' | 'unconfirmed' | 'refuted';
  publicRequirement: string | null;
  observation: string;
  hypothesis: string | null;
  limitations: string[];
  evidence: E[];
  counterEvidence: E[];
};

function citations(fields: typeof citationFields, minItems: number) {
  return {
    type: 'array',
    items: recordSchema(fields),
    minItems,
    maxItems: 5,
    uniqueItems: true,
  };
}
const behaviorStatuses = ['observed', 'not_observed', 'unknown'] as const;
const recurrenceStatuses = ['yes', 'no', 'unknown'] as const;
const behaviorVerificationStatuses = [
  'observed_all',
  'observed_partial',
  'not_observed',
  'unknown',
] as const;

type BehaviorRollout<E> = {
  rollout: number;
  expectedBehaviorStatus: (typeof behaviorStatuses)[number];
  originalIssueRecurred: (typeof recurrenceStatuses)[number];
  behaviorEvidence: E[];
  issueEvidence: E[];
  limitations: string[];
};
type BehaviorAnalysis = {
  changeId: string;
  rollouts: BehaviorRollout<Citation>[];
};
export type BehaviorCheck = {
  changeId: string;
  expectedBehaviorStatus: (typeof behaviorVerificationStatuses)[number];
  observedRollouts: number[];
  originalIssueRecurred: (typeof recurrenceStatuses)[number] | 'partial';
  rollouts: BehaviorRollout<EvidenceExcerpt>[];
};
export type BehaviorExpectation = {
  changeId: string;
  description: string;
  expectedBehavior: string;
  patternIds: string[];
  priorPatterns: { patternId: string; mechanism: string }[];
};

function behaviorRollouts(fields: typeof citationFields) {
  return {
    type: 'array',
    minItems: 1,
    items: recordSchema({
      rollout: positiveInteger,
      expectedBehaviorStatus: { enum: [...behaviorStatuses] },
      originalIssueRecurred: { enum: [...recurrenceStatuses] },
      behaviorEvidence: citations(fields, 0),
      issueEvidence: citations(fields, 0),
      limitations: harnessList(),
    }),
  };
}

export const taskAnalysisSchema = recordSchema({
  findings: {
    type: 'array',
    maxItems: 8,
    items: recordSchema({
      ...findingFields,
      evidence: citations(citationFields, 1),
      counterEvidence: citations(citationFields, 0),
    }),
  },
  behaviorChecks: {
    type: 'array',
    default: [],
    items: recordSchema({
      changeId: harnessText,
      rollouts: behaviorRollouts(citationFields),
    }),
  },
  limitations: harnessList(),
});
export type TaskAnalysis = {
  findings: Finding<Citation>[];
  behaviorChecks: BehaviorAnalysis[];
  limitations: string[];
};

export type TaskFinding = Finding<EvidenceExcerpt> & { findingId: string };
const taskDiagnosisSchema = recordSchema(
  {
    taskId: harnessText,
    path: harnessText,
    summary: harnessText,
    limitations: harnessList(),
    behaviorChecks: {
      type: 'array',
      default: [],
      items: recordSchema({
        changeId: harnessText,
        expectedBehaviorStatus: { enum: [...behaviorVerificationStatuses] },
        observedRollouts: {
          type: 'array',
          uniqueItems: true,
          items: positiveInteger,
        },
        originalIssueRecurred: { enum: [...recurrenceStatuses, 'partial'] },
        rollouts: behaviorRollouts(excerptFields),
      }),
    },
    findings: {
      type: 'array',
      items: recordSchema({
        findingId: harnessText,
        ...findingFields,
        evidence: citations(excerptFields, 1),
        counterEvidence: citations(excerptFields, 0),
      }),
    },
  },
  ['taskId', 'path', 'limitations', 'behaviorChecks', 'findings'],
);
export type TaskDiagnosis = {
  taskId: string;
  path: string;
  summary?: string;
  limitations: string[];
  findings: TaskFinding[];
  behaviorChecks?: BehaviorCheck[];
};
export const diagnosisSchema = recordSchema({
  schemaVersion: { const: 'rsi.harness-execution-diagnosis/v1' },
  experimentId: harnessText,
  candidateRef: harnessText,
  round: positiveInteger,
  tasks: { type: 'array', items: taskDiagnosisSchema },
});
export type HarnessDiagnosis = {
  schemaVersion: 'rsi.harness-execution-diagnosis/v1';
  experimentId: string;
  candidateRef: string;
  round: number;
  tasks: TaskDiagnosis[];
};

export function resolveBehaviorChecks(
  traces: TrainingTrace[],
  expectations: BehaviorExpectation[],
  analyses: BehaviorAnalysis[],
): BehaviorCheck[] {
  const submitted = new Map(
    analyses.map((analysis) => [analysis.changeId, analysis]),
  );
  if (
    analyses.length !== expectations.length ||
    submitted.size !== analyses.length
  )
    throw new OperationRejectedError(
      'Report one behavior check for each expected change',
    );

  return expectations.map((expectation) => {
    const analysis = submitted.get(expectation.changeId);
    if (!analysis || analysis.rollouts.length !== traces.length)
      throw new OperationRejectedError(
        'Missing behavior check or rollout for change ' + expectation.changeId,
      );
    const seen = new Set<number>();
    const rollouts = analysis.rollouts
      .map((rollout) => {
        const index = rollout.rollout;
        if (!traces[index - 1] || seen.has(index))
          throw new OperationRejectedError(
            'Invalid or duplicate behavior rollout ' + index,
          );
        seen.add(index);

        const {
          expectedBehaviorStatus,
          originalIssueRecurred,
          behaviorEvidence,
          issueEvidence,
        } = rollout;
        if (
          (expectedBehaviorStatus !== 'unknown' && !behaviorEvidence.length) ||
          (originalIssueRecurred !== 'unknown' &&
            (!issueEvidence.length || !expectation.priorPatterns.length))
        )
          throw new OperationRejectedError(
            'Behavior and original issue claims require evidence from the same rollout',
          );
        if (
          (expectedBehaviorStatus === 'unknown' ||
            originalIssueRecurred === 'unknown') &&
          !rollout.limitations.length
        )
          throw new OperationRejectedError(
            'Explain the limits of unknown behavior or recurrence',
          );
        function resolve(cite: Citation): EvidenceExcerpt {
          if (cite.rollout !== index)
            throw new OperationRejectedError(
              'Behavior citation must be from its own rollout',
            );
          return resolveCitation(traces, cite);
        }
        return {
          ...rollout,
          behaviorEvidence: behaviorEvidence.map(resolve),
          issueEvidence: issueEvidence.map(resolve),
        };
      })
      .sort((a, b) => a.rollout - b.rollout);
    const observedRollouts = rollouts
      .filter((rollout) => rollout.expectedBehaviorStatus === 'observed')
      .map((rollout) => rollout.rollout);
    const recurrences = rollouts.filter(
      (rollout) => rollout.originalIssueRecurred === 'yes',
    ).length;
    return {
      changeId: expectation.changeId,
      expectedBehaviorStatus:
        observedRollouts.length === rollouts.length
          ? 'observed_all'
          : observedRollouts.length
            ? 'observed_partial'
            : rollouts.every(
                  (rollout) =>
                    rollout.expectedBehaviorStatus === 'not_observed',
                )
              ? 'not_observed'
              : 'unknown',
      observedRollouts,
      originalIssueRecurred:
        recurrences === rollouts.length
          ? 'yes'
          : recurrences
            ? 'partial'
            : rollouts.every(
                  (rollout) => rollout.originalIssueRecurred === 'no',
                )
              ? 'no'
              : 'unknown',
      rollouts,
    };
  });
}

export function resolveCitation(
  traces: TrainingTrace[],
  cite: Citation,
): EvidenceExcerpt {
  const trace = traces[cite.rollout - 1];
  const file =
    trace && Object.hasOwn(trace.files, cite.path)
      ? trace.files[cite.path]
      : undefined;
  for (const span of file?.spans ?? []) {
    const line = span.text.split('\n')[cite.line - span.startLine];
    const at = line?.indexOf(cite.quote) ?? -1;
    if (line === undefined || at < 0 || !trace || !file) continue;
    const toolOutput = cite.path.startsWith('tool-outputs/');
    const event = toolOutput ? {} : executionEvent(line);
    const data = eventData(event);
    const archivedResult = toolAttachmentPath(event);
    const excerptStart = Math.max(0, at - 420);
    const excerptEnd = Math.min(line.length, at + cite.quote.length + 420);
    return {
      ...cite,
      measurementRef: trace.measurementRef,
      attemptId: trace.attemptId,
      sourceArtifactRef: file.sourceArtifactRef,
      sourcePointer: file.sourcePointer,
      seq:
        typeof event.seq === 'number' && Number.isSafeInteger(event.seq)
          ? event.seq
          : (file.toolResult?.seq ?? null),
      callId:
        typeof data.callId === 'string' && data.callId
          ? data.callId
          : (file.toolResult?.callId ?? null),
      attachmentPath: toolOutput ? cite.path : archivedResult,
      archivedPreview:
        archivedResult && typeof data.truncated === 'boolean'
          ? data.truncated
          : null,
      originalToolResultBytes:
        archivedResult &&
        typeof data.originalBytes === 'number' &&
        Number.isSafeInteger(data.originalBytes)
          ? data.originalBytes
          : null,
      archivedToolResultBytes:
        archivedResult &&
        typeof data.storedBytes === 'number' &&
        Number.isSafeInteger(data.storedBytes)
          ? data.storedBytes
          : null,
      sourceTruncated: file.sourceTruncated,
      debuggerExcerpted:
        file.excerpted || excerptStart > 0 || excerptEnd < line.length,
      excerpt: line.slice(excerptStart, excerptEnd),
    };
  }
  throw new OperationRejectedError(
    'Quote must match the supplied evidence at rollout ' +
      cite.rollout +
      ', ' +
      cite.path +
      ', line ' +
      cite.line,
  );
}
