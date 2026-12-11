import type { JsonSchema } from '../../contracts/index.js';
import {
  fileConfigProperties,
  type FileApplicationConfig,
} from '../shared/file-application/files.js';

export type BundleVerification = {
  contractFile?: string;
  staticSourceCheck?: boolean;
  slotExports?: { directory: string; requiredExports: string[] }[];
};
export type AgentbundleConfig = FileApplicationConfig & {
  verification?: BundleVerification;
};

export const configSchema: JsonSchema = {
  type: 'object',
  properties: {
    ...fileConfigProperties,
    verification: {
      type: 'object',
      additionalProperties: false,
      properties: {
        contractFile: {
          type: 'string',
          pattern: '^[A-Za-z0-9_-][A-Za-z0-9_.-]*$',
        },
        staticSourceCheck: { type: 'boolean' },
        slotExports: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['directory', 'requiredExports'],
            properties: {
              directory: { type: 'string', minLength: 1 },
              requiredExports: {
                type: 'array',
                minItems: 1,
                uniqueItems: true,
                items: {
                  type: 'string',
                  pattern: '^[A-Za-z_$][A-Za-z0-9_$]*$',
                },
              },
            },
          },
        },
      },
    },
  },
  required: ['target', 'baseline'],
  additionalProperties: false,
};
