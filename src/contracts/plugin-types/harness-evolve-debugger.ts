import { defineContract } from '../contract.js';
import { recordSchema } from '../models/measurement.js';
import {
  harnessText as ref,
  harnessList,
  nullableHarnessRef,
} from '../models/harness-evolve.js';
export type HarnessDebuggerInput = {
  round: number;
  candidateRef: string;
  measurementRefs: string[];
  ledgerStateRef: string;
  priorPatternsRef: string | null;
};
export type HarnessDebuggerOutput = {
  diagnosisRef: string;
  patternsRef: string;
  telemetryRef: string;
  summary: string;
};
export const harnessDebuggerContract = defineContract({
  id: 'contract.harness-evolve-debugger',
  input_schema: recordSchema({
    round: { type: 'integer', minimum: 1 },
    candidateRef: ref,
    measurementRefs: harnessList(1),
    ledgerStateRef: ref,
    priorPatternsRef: nullableHarnessRef,
  }),
  output_schema: recordSchema({
    diagnosisRef: ref,
    patternsRef: ref,
    telemetryRef: ref,
    summary: ref,
  }),
});
