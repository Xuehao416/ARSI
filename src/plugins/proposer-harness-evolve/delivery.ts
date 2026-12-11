import {
  OperationRejectedError,
  harnessDeliveryManifestSchema,
  parseFileTree,
  type Candidate,
  type HarnessManifest,
  type HarnessPatterns,
  type JsonObject,
  type RuntimeContext,
} from '../../contracts/index.js';
import { changedFilePaths, filesByPath } from '../../shared/file-tree-diff.js';
import { parseConfig } from '../../shared/schema.js';
import {
  validateChangeHistory,
  type LedgerState,
} from '../shared/harness-evolve/state.js';
import type { Config } from './schema.js';

export async function validateDelivery(
  ctx: RuntimeContext,
  ref: string,
  parent: Candidate,
  state: LedgerState,
  patterns: HarnessPatterns,
  config: Config,
  editConstraints?: JsonObject,
) {
  const tree = parseFileTree(await ctx.artifacts.readJson(ref));
  const before = parseFileTree(
    await ctx.artifacts.readJson(parent.artifactRef),
  );
  const entry = tree.files.find((f) => f.path === 'change-manifest.json');
  if (
    !entry ||
    tree.files.some((f) => f !== entry && !f.path.startsWith('candidate/'))
  )
    throw new OperationRejectedError(
      'Deliver only candidate/ and change-manifest.json',
    );
  const files = tree.files
    .filter((f) => f !== entry)
    .map((f) => ({ ...f, path: f.path.slice('candidate/'.length) }));
  if (!files.length)
    throw new OperationRejectedError('Missing candidate directory');
  const paths = [
    ...changedFilePaths(filesByPath(before.files), filesByPath(files)),
  ];
  let manifest: HarnessManifest;
  try {
    manifest = parseConfig<HarnessManifest>(
      harnessDeliveryManifestSchema,
      JSON.parse(
        new TextDecoder('utf8', { fatal: true }).decode(
          Buffer.from(entry.base64, 'base64'),
        ),
      ),
      'change-manifest.json',
    );
    validateChangeHistory(manifest.changes, state);
    const declared = new Set(manifest.changes.flatMap((c) => c.files));
    if (declared.size !== paths.length || paths.some((p) => !declared.has(p)))
      throw new Error(
        'Changed paths and manifest files must match exactly. Changed: ' +
          JSON.stringify(paths) +
          '; declared: ' +
          JSON.stringify([...declared]),
      );
    const descriptions = new Set<string>();
    for (const c of manifest.changes) {
      if (!config.supportedComponents.includes(c.componentLayer))
        throw new Error('Unsupported componentLayer: ' + c.componentLayer);
      const refs = c.patternIds.map((id) =>
        patterns.patterns.find((p) => p.patternId === id),
      );
      if (refs.some((p) => !p))
        throw new Error('Unknown pattern ID in ' + c.changeId);
      if (c.action !== 'revert' && refs.some((p) => p?.status === 'resolved'))
        throw new Error('Use an active pattern for a new or modified change');

      if (
        c.action !== 'revert' &&
        config.requireCrossTaskPattern &&
        !refs.some((p) => p && p.affectedTaskIds.length > 1)
      )
        throw new Error('Expected a cross-task pattern in ' + c.changeId);
      for (const file of c.files) {
        const key = JSON.stringify([
          file,
          c.location.trim(),
          c.description.trim(),
        ]);
        if (descriptions.has(key))
          throw new Error(
            'Describe each change at its own location in ' + file,
          );
        descriptions.add(key);
      }
    }
  } catch (error) {
    throw new OperationRejectedError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
  ctx.signal.throwIfAborted();
  const candidateArtifactRef = paths.length
    ? await ctx.artifacts.putJson({ kind: 'file-tree', files })
    : parent.artifactRef;
  if (paths.length)
    await ctx.application({
      action: 'validate',
      parentCandidateRef: parent.ref,
      artifactRef: candidateArtifactRef,
      ...(editConstraints && { editConstraints }),
    });
  return { candidateArtifactRef, manifest };
}
