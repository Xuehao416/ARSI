import { defineContract } from '../contract.js';
import { recordSchema } from '../models/measurement.js';
import {
  harnessText as ref,
  harnessList as list,
  nullableHarnessRef as nullable,
} from '../models/harness-evolve.js';
type Evaluation = {
  candidateRef: string;
  trainMeasurementRefs: string[];
  validationMeasurementRef: string | null;
  stateRef: string;
};
export type HarnessLedgerInput =
  | {
      action: 'initialize';
      baselineCandidateRef: string;
      trainTaskIds: string[];
      validationTaskIds: string[];
      k: number;
    }
  | ({ action: 'record_baseline' } & Evaluation)
  | ({
      action: 'record_round';
      round: number;
      parentCandidateRef: string;
      manifestRef: string;
    } & Evaluation)
  | { action: 'finalize'; stateRef: string };
export type HarnessLedgerOutput = {
  action: HarnessLedgerInput['action'];
  stateRef: string;
  currentCandidateRef: string;
  bestCandidateRef: string;
  bestTrainMeasurementRefs: string[];
  bestValidationMeasurementRef: string | null;
  attributionReportRef: string | null;
  ledgerRef: string | null;
};
const evaluation = {
  stateRef: ref,
  candidateRef: ref,
  trainMeasurementRefs: list(1),
  validationMeasurementRef: nullable,
};
export const harnessLedgerContract = defineContract({
  id: 'contract.harness-evolve-ledger',
  input_schema: {
    oneOf: [
      recordSchema({
        action: { const: 'initialize' },
        baselineCandidateRef: ref,
        trainTaskIds: list(1),
        validationTaskIds: list(),
        k: { type: 'integer', minimum: 1 },
      }),
      recordSchema({ action: { const: 'record_baseline' }, ...evaluation }),
      recordSchema({
        action: { const: 'record_round' },
        round: { type: 'integer', minimum: 1 },
        parentCandidateRef: ref,
        manifestRef: ref,
        ...evaluation,
      }),
      recordSchema({ action: { const: 'finalize' }, stateRef: ref }),
    ],
  },
  output_schema: recordSchema({
    action: {
      enum: ['initialize', 'record_baseline', 'record_round', 'finalize'],
    },
    stateRef: ref,
    currentCandidateRef: ref,
    bestCandidateRef: ref,
    bestTrainMeasurementRefs: list(),
    bestValidationMeasurementRef: nullable,
    attributionReportRef: nullable,
    ledgerRef: nullable,
  }),
});
