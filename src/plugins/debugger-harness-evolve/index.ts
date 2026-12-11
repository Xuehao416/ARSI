import {
  harnessDebuggerContract,
  type OperationDefinition,
  type HarnessDebuggerInput,
  type HarnessDebuggerOutput,
} from '../../contracts/index.js';
import { configSchema, type Config } from './schema.js';
import { createDebugger } from './service.js';
export const harnessDebuggerDefinition: OperationDefinition<
  HarnessDebuggerInput,
  HarnessDebuggerOutput,
  Config
> = {
  id: 'debugger.harness-evolve',
  description:
    'Distill training traces into task diagnoses and cross-task failure patterns.',
  contract: harnessDebuggerContract,
  configSchema,
  create: createDebugger,
};
