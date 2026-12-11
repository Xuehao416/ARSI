import type { JsonObject } from '../json.js';
import { recordSchema } from './measurement.js';

export const harnessText = { type: 'string', minLength: 1, pattern: '\\S' };
export const nullableHarnessRef = { anyOf: [harnessText, { type: 'null' }] };
export const harnessList = (minItems = 0) => ({
  type: 'array',
  uniqueItems: true,
  minItems,
  items: harnessText,
});
export type HarnessChange = {
  changeId: string;
  action: 'add' | 'modify' | 'revert';
  componentLayer: string;
  componentIds: string[];
  files: string[];
  location: string;
  description: string;
  patternIds: string[];
  expectedFixes: string[];
  expectedBehavior?: string;
  riskTasks: string[];
  revertsChangeId?: string;
};
export type HarnessManifest = { changes: HarnessChange[] };
function manifestSchema(requireExpectedBehavior: boolean): JsonObject {
  return recordSchema({
    changes: {
      type: 'array',
      items: {
        ...recordSchema(
          {
            changeId: harnessText,
            action: { enum: ['add', 'modify', 'revert'] },
            componentLayer: harnessText,
            componentIds: { ...harnessList(), default: [] },
            files: harnessList(1),
            location: harnessText,
            description: harnessText,
            patternIds: harnessList(),
            expectedFixes: harnessList(),
            expectedBehavior: harnessText,
            riskTasks: harnessList(),
            revertsChangeId: harnessText,
          },
          [
            'changeId',
            'action',
            'componentLayer',
            'files',
            'location',
            'description',
            'patternIds',
            'expectedFixes',
            'riskTasks',
          ],
        ),
        if: { properties: { action: { const: 'revert' } } },
        then: { required: ['revertsChangeId'] },
        else: {
          not: { required: ['revertsChangeId'] },
          required: requireExpectedBehavior ? ['expectedBehavior'] : [],
          properties: { patternIds: { minItems: 1 } },
        },
      },
    },
  });
}

// Existing manifests may predate execution behavior verification.
export const harnessManifestSchema = manifestSchema(false);
export const harnessDeliveryManifestSchema = manifestSchema(true);
export type HarnessPatternSummary = {
  patternId: string;
  title: string;
  status: 'new' | 'persisting' | 'resolved' | 'regressed';
  recommendedLayer: string;
  mechanism: string;
};
export const harnessPatternFields = {
  patternId: harnessText,
  title: harnessText,
  status: { enum: ['new', 'persisting', 'resolved', 'regressed'] },
  recommendedLayer: harnessText,
  mechanism: harnessText,
};
export type HarnessPattern = HarnessPatternSummary & {
  affectedTaskIds: string[];
  frequency: number;
  evidenceRefs: { taskId: string; findingId: string; path: string }[];
};
export type HarnessPatterns = {
  schemaVersion: 'rsi.harness-execution-patterns/v1';
  experimentId: string;
  candidateRef: string;
  round: number;
  patterns: HarnessPattern[];
  priorityOrder: string[];
};
export const harnessPatternsSchema = recordSchema({
  schemaVersion: { const: 'rsi.harness-execution-patterns/v1' },
  experimentId: harnessText,
  candidateRef: harnessText,
  round: { type: 'integer', minimum: 1 },
  patterns: {
    type: 'array',
    items: recordSchema({
      ...harnessPatternFields,
      affectedTaskIds: harnessList(1),
      frequency: { type: 'integer', minimum: 1 },
      evidenceRefs: {
        type: 'array',
        minItems: 1,
        items: recordSchema({
          taskId: harnessText,
          findingId: harnessText,
          path: harnessText,
        }),
      },
    }),
  },
  priorityOrder: harnessList(),
});
