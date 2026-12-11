import { harnessText, recordSchema } from '../../contracts/index.js';
export type Config = { metric?: string };
export const configSchema = recordSchema(
  { metric: { ...harnessText, default: 'successRate' } },
  [],
);
