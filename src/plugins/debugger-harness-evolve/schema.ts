import {
  harnessList,
  harnessText as text,
  recordSchema,
} from '../../contracts/index.js';
export type Config = {
  agentRef?: string;
  supportedComponents: string[];
  stage1Prompt: string;
  stage2Prompt: string;
  stage1Concurrency?: number;
  maxTrajectoryBytesPerRollout?: number;
  maxAuditEventsPerRollout?: number;
  evidenceView?: 'execution';
};
const prompt = { ...text, 'x-rsi-path': 'file' };
export const configSchema = recordSchema(
  {
    agentRef: {
      ...text,
      default: 'agent.default',
      'x-rsi-binding': 'contract.agent',
    },
    supportedComponents: harnessList(1),
    stage1Prompt: prompt,
    stage2Prompt: prompt,
    stage1Concurrency: { type: 'integer', minimum: 1, default: 4 },
    maxTrajectoryBytesPerRollout: {
      type: 'integer',
      minimum: 1,
      default: 163840,
    },
    maxAuditEventsPerRollout: { type: 'integer', minimum: 0, default: 200 },
    evidenceView: { const: 'execution', default: 'execution' },
  },
  ['supportedComponents', 'stage1Prompt', 'stage2Prompt'],
);
