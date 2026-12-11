import assert from 'node:assert/strict';
import {
  mkdtemp,
  cp,
  mkdir,
  readFile,
  writeFile,
  rm,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

test('DSH installs five layers, isolates failures, disposes on unload and caps audit size', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-loader-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plugin = join(root, 'plugin');
  await cp(
    resolve('examples/harness/dsh-harness-evolve/baseline/plugins/evolve-base'),
    plugin,
    { recursive: true },
  );
  await writeFile(
    join(plugin, 'hooks/00-throw.mjs'),
    "throw Error('bad load')",
  );
  await writeFile(
    join(plugin, 'hooks/01-runtime.mjs'),
    "export const id='fault',events=['tools/pre-execute'];export function handle(){throw Error('bad hook');}",
  );
  const { apply } = await import(pathToFileURL(join(plugin, 'index.js')).href);
  const old = process.env.ARSI_AGENT_OUTPUT_DIR;
  t.after(() => {
    if (old === undefined) delete process.env.ARSI_AGENT_OUTPUT_DIR;
    else process.env.ARSI_AGENT_OUTPUT_DIR = old;
  });
  for (const large of [false, true]) {
    const out = join(root, large ? 'bytes' : 'count');
    await mkdir(out);
    process.env.ARSI_AGENT_OUTPUT_DIR = out;
    const order: string[] = [],
      disposed: string[] = [],
      effects: (() => void)[] = [],
      handlers: ((...args: unknown[]) => Promise<unknown>)[] = [];
    let runTool:
      | ((args: unknown, exec: unknown) => Promise<string>)
      | undefined;
    apply({
      systemPrompt: {
        section(section: { name: string }) {
          order.push(section.name);
        },
      },
      on(event: string, fn: (typeof handlers)[number]) {
        order.push(event);
        handlers.push(fn);
        return () => {
          disposed.push(event);
        };
      },
      tools: {
        register(spec: { name: string; execute: typeof runTool }) {
          order.push(spec.name);
          runTool = spec.execute;
          return () => {
            disposed.push(spec.name);
          };
        },
      },
      effect(setup: () => () => void) {
        effects.push(setup());
      },
    });
    assert.deepEqual(order, [
      'evolve:prompts',
      'evolve:skills',
      'evolve:memory',
      'tools/pre-execute',
      'tools/pre-execute',
      'format_checklist',
    ]);
    assert.deepEqual(disposed, []);
    const exec = {
      name: 'lookup',
      arguments: {},
      callId: 'a',
      signal: new AbortController().signal,
    };
    let delegated = 0;
    const next = async () => {
      delegated++;
      return { kind: 'allow' };
    };
    assert.deepEqual(await handlers[0]!(exec, next), { kind: 'allow' });
    assert.equal(delegated, 1);
    assert.equal(await runTool!({ steps: ['review'] }, exec), '[ ] review');
    for (let i = 0; i < (large ? 100 : 1250); i++)
      await handlers[1]!(
        { ...exec, callId: large ? 'x'.repeat(5000) : String(i) },
        next,
      );
    if (process.platform === 'linux') {
      const written = await stat(join(out, 'runtime-events.jsonl')),
        owner = await stat(out);
      assert.equal(written.uid, owner.uid);
      assert.equal(written.gid, owner.gid);
      assert.equal(written.mode & 0o777, 0o600);
    }
    const bytes = await readFile(join(out, 'runtime-events.jsonl'));
    const log = bytes
      .toString()
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l));
    for (const ev of [
      'load_error',
      'loaded',
      'triggered',
      'error_fallback_allow',
      'completed',
    ])
      assert.ok(
        log.some((x) => x.event === ev),
        ev,
      );
    assert.equal(log.at(-1).event, 'audit_truncated');
    assert.equal(log.filter((e) => e.event === 'audit_truncated').length, 1);
    assert.ok(bytes.length <= 512 * 1024);
    assert.ok(log.length <= 2000);
    if (!large) assert.equal(log.length, 2000);
    for (const cleanup of effects) cleanup();
    assert.equal(disposed.length, 3);
  }
});
