import { execFile } from 'node:child_process';
import { createRequire, isBuiltin } from 'node:module';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  matchesGlob,
  relative,
  resolve,
  sep,
} from 'node:path';
import { promisify } from 'node:util';
import { parse, type AnyNode } from 'acorn';
import { OperationRejectedError } from '../../contracts/index.js';
import { safePath } from '../shared/file-application/target.js';
import type { BundleVerification } from './schema.js';

const run = promisify(execFile);
const sourceExtension = /\.(?:c|m)?js$/;
function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
function nodes(value: unknown): value is AnyNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string'
  );
}
function* descendants(node: AnyNode): Generator<AnyNode> {
  yield node;
  for (const child of Object.values(node)) {
    if (nodes(child)) yield* descendants(child);
    else if (Array.isArray(child))
      for (const part of child) if (nodes(part)) yield* descendants(part);
  }
}
async function* sources(directory: string): AsyncGenerator<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) yield* sources(file);
    else if (entry.isFile() && sourceExtension.test(file)) yield file;
  }
}

async function checkSource(
  file: string,
  root: string,
  base: string,
  pkg: Record<string, unknown>,
  required: readonly string[],
  syntax: boolean,
  signal: AbortSignal,
): Promise<void> {
  const label = relative(base, file);
  const fail = (message: string, line?: number): never => {
    throw new OperationRejectedError(
      label + (line ? ':' + line : '') + ': ' + message,
    );
  };
  if (syntax) {
    try {
      await run(process.execPath, ['--check', file], {
        signal,
        timeout: 10000,
        env: { ...process.env, NODE_OPTIONS: '' },
      });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && 'stderr' in error)
        fail(String(error.stderr).replaceAll(file, label));
      throw error;
    }
  }
  const source = await readFile(file, { encoding: 'utf8', signal });
  const module =
    extname(file) === '.mjs' ||
    (extname(file) !== '.cjs' && pkg.type === 'module');
  let ast;
  try {
    ast = parse(source, {
      ecmaVersion: 'latest',
      sourceType: module ? 'module' : 'commonjs',
      locations: true,
    });
  } catch (error) {
    throw new OperationRejectedError(label + ': ' + String(error));
  }
  const names = new Set<string>();
  for (const node of descendants(ast)) {
    if (node.type === 'ExportNamedDeclaration') {
      for (const spec of node.specifiers)
        names.add(
          spec.exported.type === 'Identifier'
            ? spec.exported.name
            : String(spec.exported.value),
        );
      const dec = node.declaration;
      if (dec?.type === 'VariableDeclaration')
        for (const v of dec.declarations)
          if (v.id.type === 'Identifier') names.add(v.id.name);
      if (
        (dec?.type === 'FunctionDeclaration' ||
          dec?.type === 'ClassDeclaration') &&
        dec.id
      )
        names.add(dec.id.name);
    }
    if (!syntax) continue;
    const common =
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'require';
    const from = common
      ? node.arguments[0]
      : node.type === 'ImportExpression'
        ? node.source
        : node.type === 'ImportDeclaration' ||
            node.type === 'ExportNamedDeclaration' ||
            node.type === 'ExportAllDeclaration'
          ? node.source
          : undefined;
    if (!from) continue;
    const line = node.loc?.start.line;
    if (from.type !== 'Literal' || typeof from.value !== 'string') {
      fail('Expected a literal module path', line);
      continue;
    }
    const spec = from.value;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const target = resolve(dirname(file), spec);
      if (!within(root, target)) fail('Import leaves plugin: ' + spec, line);
      try {
        const resolved = await realpath(
          common ? createRequire(file).resolve(target) : target,
        );
        if (!within(root, resolved) || !(await lstat(resolved)).isFile())
          fail('Invalid local import: ' + spec, line);
      } catch (error) {
        if (error instanceof OperationRejectedError) throw error;
        fail('Missing local import: ' + spec, line);
      }
    } else {
      const dependency = spec
        .split('/')
        .slice(0, spec.startsWith('@') ? 2 : 1)
        .join('/');
      const declared = [pkg.dependencies, pkg.peerDependencies].some(
        (deps) =>
          deps && typeof deps === 'object' && Object.hasOwn(deps, dependency),
      );
      if (!(spec.startsWith('node:') && isBuiltin(spec)) && !declared)
        fail('Undeclared import: ' + spec, line);
    }
  }
  for (const name of required)
    if (!names.has(name)) fail('Missing slot export ' + name);
}
export async function verifyBundleSources(
  directory: string,
  manifest: { kind: string; plugins?: readonly string[] },
  config: BundleVerification,
  signal: AbortSignal,
  protectedPaths: readonly string[] = [],
): Promise<void> {
  if (config.contractFile) {
    const name = safePath(config.contractFile);
    const file = join(directory, name);
    try {
      if (
        basename(name) !== name ||
        !(await lstat(file)).isFile() ||
        !new TextDecoder('utf-8', { fatal: true })
          .decode(await readFile(file, { signal }))
          .trim()
      )
        throw new Error('expected a nonempty regular UTF-8 file');
    } catch (error) {
      signal.throwIfAborted();
      throw new OperationRejectedError(name + ': ' + String(error));
    }
  }
  if (!config.staticSourceCheck && !config.slotExports?.length) return;
  if (manifest.kind !== 'dsh-agent-bundle' || !manifest.plugins)
    throw new OperationRejectedError(
      'Source verification is not configured for ' + manifest.kind,
    );
  const roots = manifest.plugins.map((path) => resolve(directory, path));
  const slots = new Map<string, string[]>();
  for (const slot of config.slotExports ?? []) {
    const path = resolve(directory, safePath(slot.directory));
    if (!roots.some((root) => within(root, path)))
      throw new OperationRejectedError(
        'Slot outside declared plugins: ' + slot.directory,
      );
    slots.set(path, slot.requiredExports);
  }
  for (const root of roots) {
    if (!within(directory, root))
      throw new OperationRejectedError('Invalid plugin directory');
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    for await (const file of sources(root)) {
      signal.throwIfAborted();
      const required = protectedPaths.some((pattern) =>
        matchesGlob(relative(directory, file), pattern),
      )
        ? []
        : (slots.get(dirname(file)) ?? []);
      if (config.staticSourceCheck || required.length)
        await checkSource(
          file,
          root,
          directory,
          pkg,
          required,
          config.staticSourceCheck === true,
          signal,
        );
    }
  }
}
