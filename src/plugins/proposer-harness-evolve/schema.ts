import { harnessList, type JsonSchema } from '../../contracts/index.js';
import {
  agentConfigSchema,
  type AgentEditingConfig,
} from '../shared/agent-editing/schema.js';
import {
  roleNamePattern,
  type AgentRole,
} from '../shared/agent-editing/project.js';
export type Config = AgentEditingConfig & {
  supportedComponents: string[];
  requireCrossTaskPattern?: boolean;
  subagents?: AgentRole[];
};
export const configSchema: JsonSchema = {
  ...agentConfigSchema,
  required: [...agentConfigSchema.required, 'supportedComponents'],
  properties: {
    ...agentConfigSchema.properties,
    supportedComponents: harnessList(1),
    requireCrossTaskPattern: { type: 'boolean', default: false },
    subagents: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'prompt'],
        properties: {
          name: { type: 'string', pattern: roleNamePattern },
          description: { type: 'string', minLength: 1 },
          prompt: { type: 'string', 'x-rsi-path': 'file' },
        },
      },
    },
  },
};
