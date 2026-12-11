import { BundleError, createBundleSdk } from 'agent-bundle-core';
import { OperationRejectedError } from '../../contracts/index.js';
import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import {
  createFileApplication,
  type FileApplication,
} from '../shared/file-application/files.js';
import { matchesGlob } from 'node:path';
import { verifyBundleSources } from './verify-sources.js';
import { validateSkills } from './skills.js';
import type { AgentbundleConfig } from './schema.js';
import { checkAgentbundleApplication } from './doctor.js';

export async function createApplicationAgentbundle(
  config: AgentbundleConfig,
  services: RuntimeContext<AgentbundleConfig>,
): Promise<FileApplication> {
  const operation = await createFileApplication(config, services, {
    capability: 'agentbundle',
    async verify(directory, context): Promise<JsonObject> {
      context.signal.throwIfAborted();
      await validateSkills(directory);
      const verified = await createBundleSdk()
        .verify(directory)
        .catch((error: unknown) => {
          if (error instanceof BundleError && error.code !== 'INTERNAL')
            throw new OperationRejectedError(error.message, { cause: error });
          throw error;
        });
      context.signal.throwIfAborted();
      if (config.verification) {
        const name = config.verification.contractFile;
        if (
          name &&
          !operation.target.protected.some((pattern) =>
            matchesGlob(name, pattern),
          )
        )
          throw new OperationRejectedError(
            'Contract file must be protected: ' + name,
          );
        await verifyBundleSources(
          directory,
          verified.manifest,
          config.verification,
          context.signal,
          operation.target.protected,
        );
      }
      return {
        bundleDigest: verified.digest,
        bundleKind: verified.manifest.kind,
        harnessVersionRange: verified.manifest.harnessVersion,
      };
    },
    async acquire(_directory, identity): Promise<JsonObject> {
      return { kind: 'agentbundle', ...identity };
    },
    async release(): Promise<void> {},
    async dispose(): Promise<void> {},
  });
  services.event?.on('rsi/doctor', (request) =>
    checkAgentbundleApplication(request, operation),
  );
  return operation;
}
