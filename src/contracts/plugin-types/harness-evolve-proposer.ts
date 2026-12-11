import { defineContract } from '../contract.js';
import { recordSchema } from '../models/measurement.js';
import {
  harnessText as ref,
  harnessList,
  nullableHarnessRef,
} from '../models/harness-evolve.js';
import type { JsonObject } from '../json.js';
export type HarnessProposerInput = {
  parent: string;
  goal: string;
  sources: { candidateRef: string }[];
  diagnosisRef: string;
  patternsRef: string;
  attributionReportRef: string | null;
  ledgerStateRef: string;
  evidenceRefs: string[];
  editConstraints?: JsonObject;
};
export type HarnessProposerOutput =
  | {
      status: 'created';
      candidateRef: string;
      diffRef: string;
      manifestRef: string;
    }
  | {
      status: 'no-change';
      candidateRef: string;
      diffRef: null;
      manifestRef: null;
    };
const props = {
  parent: ref,
  goal: ref,
  sources: {
    type: 'array',
    maxItems: 1,
    items: recordSchema({ candidateRef: ref }),
  },
  diagnosisRef: ref,
  patternsRef: ref,
  attributionReportRef: nullableHarnessRef,
  ledgerStateRef: ref,
  evidenceRefs: harnessList(1),
};
export const harnessProposerContract = defineContract({
  id: 'contract.harness-evolve-proposer',
  input_schema: recordSchema(
    { ...props, editConstraints: { type: 'object' } },
    Object.keys(props),
  ),
  output_schema: {
    oneOf: [
      recordSchema({
        status: { const: 'created' },
        candidateRef: ref,
        diffRef: ref,
        manifestRef: ref,
      }),
      recordSchema({
        status: { const: 'no-change' },
        candidateRef: ref,
        diffRef: { type: 'null' },
        manifestRef: { type: 'null' },
      }),
    ],
  },
});
