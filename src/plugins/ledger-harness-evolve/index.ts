import {
  harnessLedgerContract,
  type OperationDefinition,
  type HarnessLedgerInput,
  type HarnessLedgerOutput,
} from '../../contracts/index.js';
import { configSchema, type Config } from './schema.js';
import { createLedger } from './service.js';
export const harnessLedgerDefinition: OperationDefinition<
  HarnessLedgerInput,
  HarnessLedgerOutput,
  Config
> = {
  id: 'ledger.harness-evolve',
  description:
    'Record measured harness changes and select the best evaluated candidate.',
  contract: harnessLedgerContract,
  configSchema,
  create: createLedger,
};
