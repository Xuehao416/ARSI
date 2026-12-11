import {
  harnessProposerContract,
  type OperationDefinition,
  type HarnessProposerInput,
  type HarnessProposerOutput,
} from '../../contracts/index.js';
import { configSchema, type Config } from './schema.js';
import { createProposer } from './service.js';
export const harnessProposerDefinition: OperationDefinition<
  HarnessProposerInput,
  HarnessProposerOutput,
  Config
> = {
  id: 'proposer.harness-evolve',
  description:
    'Propose a measured harness edit and its change manifest in one delivery.',
  contract: harnessProposerContract,
  configSchema,
  create: createProposer,
};
