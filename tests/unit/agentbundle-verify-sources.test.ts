import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { verifyBundleSources } from '../../src/plugins/application-agentbundle/verify-sources.js';
import { OperationRejectedError } from '../../src/contracts/index.js';

test('DSH verification is opt-in and static, rejects malformed contracts, source and imports', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'plugins/base');
  await mkdir(join(dir, 'hooks'), { recursive: true });
  const file = join(dir, 'hooks/one.mjs'),
    marker = join(root, 'executed');
  const manifest = { kind: 'dsh-agent-bundle', plugins: [dir] };
  const config = {
    contractFile: 'HARNESS_CONTRACT.md',
    staticSourceCheck: true,
    slotExports: [
      { directory: 'plugins/base/hooks', requiredExports: ['id', 'handle'] },
    ],
  };
  const verify = () =>
    verifyBundleSources(root, manifest, config, new AbortController().signal);
  await verifyBundleSources(
    resolve('examples/harness/dsh-harness2/baseline'),
    { kind: 'dsh-agent-bundle' },
    {},
    new AbortController().signal,
  );
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      type: 'module',
      peerDependencies: { 'optional-peer': '*' },
    }),
  );
  await assert.rejects(verify, /HARNESS_CONTRACT/);
  await writeFile(join(root, config.contractFile), Buffer.from([0xff]));
  await assert.rejects(verify, OperationRejectedError);
  await writeFile(join(root, config.contractFile), 'Contract');
  const tail = "\nexport const id='one'; export function handle(){}\n";
  for (const [source, pattern] of [
    ['\nconst = ;', /one.mjs:2/],
    ["import '../../../outside.mjs'", /leaves plugin/],
    ["export * from './missing.mjs'", /Missing local/],
    ["import 'undeclared/child'", /Undeclared/],
    ['import(process.env.FILE)', /literal module path/],
    ["require('wrong')", /Undeclared/],
  ] as const) {
    await writeFile(file, source + tail);
    await assert.rejects(verify, pattern);
  }
  await writeFile(file, "export const id='one';");
  await assert.rejects(verify, /Missing slot export handle/);
  await writeFile(
    file,
    "import {writeFileSync} from 'node:fs'; import 'optional-peer'; writeFileSync(" +
      JSON.stringify(marker) +
      ",'ran');" +
      tail,
  );
  await verify();
  await assert.rejects(access(marker), { code: 'ENOENT' });
});
