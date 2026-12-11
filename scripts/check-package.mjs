import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  realpath,
  readFile,
  writeFile,
  readdir,
  cp,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkOperatorConsumer } from './check-operator-consumer.mjs';
import { checkSdkConsumer } from './check-sdk-consumer.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const temporary = await realpath(await mkdtemp(join(tmpdir(), 'rsi-package-')));
const networkConfigPath = join(temporary, 'network.yaml');
const consumerEnv = {
  ...process.env,
  EVALUATOR_NETWORK_CONFIG: networkConfigPath,
};
function run(args, cwd, stdio = 'inherit') {
  const executable = process.env.npm_execpath;
  assert.ok(
    executable || process.platform !== 'win32',
    'Run this check through pnpm check:package on Windows',
  );
  const nodeScript = executable && /\.[cm]?js$/i.test(executable);
  return execFileSync(
    nodeScript ? process.execPath : (executable ?? 'pnpm'),
    nodeScript ? [executable, ...args] : args,
    {
      cwd,
      stdio,
      env: consumerEnv,
      timeout: 600000,
      encoding: 'utf8',
    },
  );
}
try {
  await writeFile(networkConfigPath, '{}\n');
  run(['pack', '--pack-destination', temporary], root, [
    'ignore',
    'ignore',
    'inherit',
  ]);
  const archives = (await readdir(temporary)).filter((name) =>
    name.endsWith('.tgz'),
  );
  assert.equal(
    archives.length,
    1,
    'pack produces exactly one distributable archive',
  );
  const consumer = join(temporary, 'consumer');
  const outside = join(temporary, 'outside-source');
  await mkdir(consumer);
  await mkdir(outside);
  const manifest = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
  );
  await writeFile(
    join(consumer, 'package.json'),
    JSON.stringify(
      {
        name: 'rsi-package-consumer',
        private: true,
        type: 'module',
        packageManager: manifest.packageManager,
      },
      null,
      2,
    ) + '\n',
  );
  // A consumer has no source-checkout overrides or access to sibling repositories.
  await writeFile(
    join(consumer, 'pnpm-workspace.yaml'),
    "allowBuilds:\n  esbuild: true\n  protobufjs: false\n  '@google/genai': false\n",
  );
  run(['add', join(temporary, archives[0])], consumer);
  const command = join(
    consumer,
    'node_modules/arsi/dist/src/entries/cli/main.js',
  );
  const help = execFileSync(process.execPath, [command, '--help'], {
    env: consumerEnv,
    cwd: outside,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.match(
    help,
    /run \[options\] <recipe.yaml>/,
    'installed executable works outside its source checkout',
  );
  assert.match(help, /reflection/);
  assert.match(help, /memory/);
  assert.match(help, /^\s+doctor \[options\] <recipe\.yaml>/m);
  assert.doesNotMatch(help, /^\s+validate(?:\s|$)/m);
  assert.throws(
    () =>
      execFileSync(process.execPath, [command, 'validate', 'recipe.yaml'], {
        env: consumerEnv,
        cwd: outside,
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 30000,
      }),
    (error) =>
      error.status === 2 && /unknown command 'validate'/.test(error.stderr),
    'installed CLI rejects the removed validate command',
  );
  for (const args of [
    ['run', '--help'],
    ['run', '-h'],
    ['reflection', '-h'],
    ['reflection', 'apply', '-h'],
    ['reflection', 'apply', '--help'],
    ['memory', '-h'],
    ['memory', 'apply', '--help'],
  ]) {
    const detail = execFileSync(process.execPath, [command, ...args], {
      env: consumerEnv,
      cwd: outside,
      encoding: 'utf8',
      timeout: 30000,
    });
    if (args[0] === 'run') assert.match(detail, /--resume/);
    else if (args.length === 2) assert.match(detail, /apply/);
    else {
      assert.match(
        detail,
        args[0] === 'memory' ? /<versionID>/ : /<revisionID>/,
      );
      assert.match(detail, /--to <directory>/);
    }
  }
  const installedManifest = JSON.parse(
    await readFile(join(consumer, 'node_modules/arsi/package.json'), 'utf8'),
  );
  assert.equal(installedManifest.name, 'arsi');
  assert.deepEqual(installedManifest.bin, {
    arsi: './dist/src/entries/cli/main.js',
  });
  const installedBin = join(
    consumer,
    'node_modules/.bin',
    process.platform === 'win32' ? 'arsi.cmd' : 'arsi',
  );
  const binHelp = execFileSync(installedBin, ['--help'], {
    env: consumerEnv,
    cwd: outside,
    encoding: 'utf8',
    timeout: 30000,
    shell: process.platform === 'win32',
  });
  assert.match(binHelp, /list \[kind\]/);

  const doctorExtension = join(consumer, 'doctor-extension');
  await mkdir(doctorExtension);
  await writeFile(join(doctorExtension, 'input.txt'), 'doctor-ready');
  await writeFile(
    join(doctorExtension, 'policy.json'),
    JSON.stringify({
      schemaVersion: 'rsi.policy/v1',
      id: 'consumer.doctor',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      require: { custom: { contract: 'contract.proposer' } },
      steps: [],
      output: {},
    }),
  );
  const doctorRecipePath = join(doctorExtension, 'recipe.json');
  await writeFile(
    doctorRecipePath,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'consumer.doctor',
      application: { plugin: 'consumer.doctor-application', config: {} },
      policy: { id: 'consumer.doctor' },
      memory: false,
      reflection: false,
      bindings: {
        custom: {
          plugin: 'proposer.consumer-doctor',
          config: { inputFile: './input.txt' },
        },
      },
    }),
  );
  await writeFile(
    join(doctorExtension, 'index.mjs'),
    `
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {proposerContract} from 'arsi/contracts';
export const customDefinition={
 id:'proposer.consumer-doctor',contract:proposerContract,
 configSchema:{type:'object',properties:{inputFile:{type:'string','x-rsi-path':'file'}},required:['inputFile']},
 async create(config, ctx){
  ctx.event.on('rsi/doctor', (context) => {
   async function isInputReady(signal) {
    if(context.binding.pluginId!=='proposer.consumer-doctor')throw Error('Missing binding metadata');
    const value=await readFile(context.binding.config.inputFile,{encoding:'utf8',signal});
    return value==='doctor-ready';
   }
   return [
    {id:'read-input',check:isInputReady,reason:'Input is not doctor-ready; correct inputFile or restore its contents.'},
    {id:'remote',reason:'This fixture does not probe remote services.'}
   ];
  });
  ctx.event.on('rsi/cleanup', ({experimentId,bindingId,dryRun}) => [
   {key:experimentId + '/' + bindingId,status:dryRun ? 'preview':'complete'},
  ]);
  return {async execute(){throw Error('unexpected proposer execution');},async dispose(){}};
 }
};
export function register(registry){
 registry.registerOperation(customDefinition);
 const unexpected=async()=>{throw Error('unexpected Application execution');};
 registry.registerApplication({
  id:'consumer.doctor-application',configSchema:{type:'object'},
  actions:{initialize:unexpected,validate:unexpected,commit:unexpected,acquire:unexpected,release:unexpected},
 });
 registry.registerPolicy('consumer.doctor',fileURLToPath(new URL('./policy.json',import.meta.url)));
}
`,
  );
  const doctorArgs = [
    command,
    'doctor',
    doctorRecipePath,
    '--plugin-dir',
    doctorExtension,
  ];
  const doctorOptions = {
    env: consumerEnv,
    cwd: outside,
    encoding: 'utf8',
    timeout: 30000,
    stdio: 'pipe',
  };
  const summary = execFileSync(process.execPath, doctorArgs, doctorOptions);
  assert.match(summary, /Doctor found no failures for consumer\.doctor/);
  assert.match(summary, /0 failed/);
  assert.match(summary, /Unchecked checks[\s\S]*custom\.remote/);
  const doctorJsonArgs = [...doctorArgs, '--json'];
  const doctorReport = JSON.parse(
    execFileSync(process.execPath, doctorJsonArgs, doctorOptions),
  );
  const sdkReport = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { doctor } from 'arsi';
       const report = await doctor(process.argv[1], { pluginDirectories: [process.argv[2]], homeDirectory: false });
       console.log(JSON.stringify(report));`,
      doctorRecipePath,
      doctorExtension,
    ],
    { ...doctorOptions, cwd: consumer },
  );
  assert.deepEqual(JSON.parse(sdkReport), doctorReport);
  assert.deepEqual(Object.keys(doctorReport).sort(), ['checks', 'recipeId']);
  assert.ok(doctorReport.checks.every(({ status }) => status !== 'failed'));
  assert.equal(
    doctorReport.checks.find(
      (check) => check.id === 'custom.resource.inputFile',
    )?.status,
    'passed',
  );
  assert.equal(
    doctorReport.checks.find((check) => check.id === 'custom.read-input')
      ?.status,
    'passed',
  );
  assert.equal(
    doctorReport.checks.find((check) => check.id === 'custom.remote')?.status,
    'unchecked',
  );
  await writeFile(join(doctorExtension, 'input.txt'), 'broken');
  assert.throws(
    () => execFileSync(process.execPath, doctorJsonArgs, doctorOptions),
    (error) => {
      assert.equal(error.status, 1);
      const report = JSON.parse(String(error.stdout));
      assert.equal(
        report.checks.find((check) => check.id === 'custom.read-input')?.status,
        'failed',
      );
      assert.equal(
        report.checks.find((check) => check.id === 'custom.remote')?.status,
        'unchecked',
      );
      return true;
    },
  );
  const inputPath = join(doctorExtension, 'input.txt');
  await rm(inputPath);
  assert.throws(
    () => execFileSync(process.execPath, doctorJsonArgs, doctorOptions),
    (error) => {
      assert.equal(error.status, 1);
      const report = JSON.parse(String(error.stdout));
      assert.deepEqual(Object.keys(report).sort(), ['checks', 'recipeId']);
      const failed = report.checks.find(
        (check) => check.id === 'custom.resource.inputFile',
      );
      assert.equal(failed?.status, 'failed');
      assert.ok(failed.reason.includes(inputPath));
      assert.match(failed.reason, /correct custom\.config\.inputFile/);
      assert.equal(
        report.checks.find((check) => check.id === 'custom.plugin')?.status,
        'unchecked',
      );
      assert.deepEqual(Object.keys(failed).sort(), [
        'binding',
        'id',
        'pluginId',
        'reason',
        'status',
      ]);
      return true;
    },
  );
  console.log(
    'Installed component doctor: registration, text and JSON diagnostics passed.',
  );

  await writeFile(inputPath, 'doctor-ready');
  const cleanupWorkspace = join(temporary, 'cleanup-workspace');
  await mkdir(cleanupWorkspace);
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          command,
          'run',
          doctorRecipePath,
          '--id',
          'saved',
          '--plugin-dir',
          doctorExtension,
        ],
        { ...doctorOptions, cwd: cleanupWorkspace },
      ),
    (error) =>
      error.status === 1 &&
      /unexpected Application execution/.test(error.stderr),
  );
  for (const dryRun of [true, false]) {
    const report = JSON.parse(
      execFileSync(
        process.execPath,
        [
          command,
          'cleanup',
          'saved',
          '--plugin-dir',
          doctorExtension,
          ...(dryRun ? ['--dry-run'] : []),
        ],
        { ...doctorOptions, cwd: cleanupWorkspace },
      ),
    );
    assert.deepEqual(report.results, [
      {
        key: 'saved/custom',
        status: dryRun ? 'preview' : 'complete',
        pluginId: 'proposer.consumer-doctor',
        bindingId: 'custom',
      },
    ]);
  }
  console.log('Installed extension cleanup passed for preview and execution.');

  for (const [kind, label] of [
    ['reflection', 'revision'],
    ['memory', 'memory'],
  ]) {
    assert.deepEqual(
      JSON.parse(
        execFileSync(process.execPath, [command, kind, 'list'], {
          env: consumerEnv,
          cwd: outside,
          encoding: 'utf8',
          timeout: 30000,
        }),
      ),
      [],
      `installed ${kind} list works outside the source checkout`,
    );
    for (const action of ['show', 'apply']) {
      const missing = label + '-missing';
      assert.throws(
        () =>
          execFileSync(
            process.execPath,
            [
              command,
              kind,
              action,
              missing,
              '--to',
              join(outside, 'exported-resource'),
            ],
            {
              env: consumerEnv,
              cwd: outside,
              encoding: 'utf8',
              stdio: 'pipe',
              timeout: 30000,
            },
          ),
        (error) =>
          new RegExp('Unknown ' + label + ' ID ' + missing, 'i').test(
            String(error.stderr),
          ),
        `installed ${kind} ${action} resolves exact identities`,
      );
    }
  }
  const extension = join(consumer, 'external-extension');
  await mkdir(extension);
  await writeFile(
    join(extension, 'index.mjs'),
    `import { defineContract } from 'arsi';
import { fileURLToPath } from 'node:url';
export function register(registry) {
  registry.registerOperation({
    id: 'external.probe',
    contract: defineContract({ id: 'contract.external-probe', input_schema: { type: 'object' }, output_schema: { type: 'object' } }),
    configSchema: { type: 'object' },
    async create() { return { async execute(input) { return input; }, async dispose() {} }; },
  });
  registry.registerPolicy('external.policy', fileURLToPath(new URL('./policy.yaml', import.meta.url)));
}
`,
  );
  await writeFile(
    join(extension, 'policy.yaml'),
    'schemaVersion: rsi.policy/v1\nid: external.policy\ninput_schema: { type: object }\noutput_schema: { type: object }\nsteps: []\noutput: {}\n',
  );
  const externalCatalog = JSON.parse(
    execFileSync(
      process.execPath,
      [command, 'catalog', '--plugin-dir', extension],
      {
        env: consumerEnv,
        cwd: outside,
        encoding: 'utf8',
        timeout: 30000,
      },
    ),
  );
  assert.ok(externalCatalog.plugins.includes('external.probe'));
  assert.ok(externalCatalog.policies.includes('external.policy'));
  const catalog = JSON.parse(
    execFileSync(process.execPath, [command, 'catalog'], {
      env: consumerEnv,
      cwd: outside,
      encoding: 'utf8',
      timeout: 30000,
    }),
  );
  assert.deepEqual(
    [...catalog.plugins].sort(),
    [
      'agent.claudecode',
      'agent.codex',
      'agent.dsh',
      'agent.opencode',
      'agent.pi',
      'application.agentbundle',
      'application.inference',
      'application.kernel',
      'debugger.harness-evolve',
      'evaluator.agentbench',
      'evaluator.gym',
      'evaluator.inferencebench',
      'evaluator.operatorbench',
      'ledger.harness-evolve',
      'memory.agent',
      'proposer.agent',
      'proposer.grid',
      'proposer.harness-evolve',
      'proposer.operator',
      'proposer.optuna',
      'proposer.pareto-evolution',
      'reflection.agent',
      'selector.artifact',
      'selector.inference',
      'selector.metric',
      'summarizer.operator',
    ],
    'all built-in plugin definitions ship in the archive',
  );
  assert.deepEqual(
    [...catalog.policies].sort(),
    [
      'policy.gepa',
      'policy.gym-rsi',
      'policy.harness2',
      'policy.harnessEvolve',
      'policy.operator-search',
      'policy.parameter-agent',
      'policy.parameter-grid',
      'policy.parameter-optuna',
      'policy.wikiskill',
    ],
    'all built-in policies ship in the archive',
  );
  for (const name of [
    'dsh-harness2',
    'dsh-harness-evolve',
    'dsh-wikiskill',
    'dsh-gepa',
  ]) {
    const example = join(outside, name);
    await cp(join(root, 'examples/harness', name), example, {
      recursive: true,
    });
  }
  checkSdkConsumer(
    join(consumer, 'node_modules/arsi'),
    join(outside, 'dsh-harness2/baseline'),
    true,
  );
  for (const name of [
    'shared',
    'parameter-grid',
    'parameter-tpe',
    'parameter-agent',
  ]) {
    await cp(
      join(root, 'examples/artifacts/inference', name),
      join(outside, name),
      { recursive: true },
    );
  }
  const packagedWorker = join(
    consumer,
    'node_modules/arsi/dist/src/plugins/proposer-optuna/python/worker.py',
  );
  assert.ok((await readFile(packagedWorker, 'utf8')).includes('import optuna'));
  assert.match(
    await readFile(join(dirname(packagedWorker), 'requirements.txt'), 'utf8'),
    /optuna==4\.5\.0/,
  );
  if (process.env.RSI_OPTUNA_PYTHON) {
    const checked = JSON.parse(
      execFileSync(process.env.RSI_OPTUNA_PYTHON, [packagedWorker], {
        env: consumerEnv,
        cwd: outside,
        input: JSON.stringify({ action: 'check' }),
        encoding: 'utf8',
        timeout: 30000,
      }),
    );
    assert.equal(checked.environment.optuna, '4.5.0');
    const sampled = JSON.parse(
      execFileSync(process.env.RSI_OPTUNA_PYTHON, [packagedWorker], {
        env: consumerEnv,
        cwd: outside,
        input: JSON.stringify({
          action: 'suggest',
          sampler: { type: 'random', seed: 42, options: {} },
          constraintHandling: 'selection-only',
          searchSpace: [{ name: 'x', distribution: 'int', low: 1, high: 3 }],
          history: [],
        }),
        encoding: 'utf8',
        timeout: 30000,
      }),
    );
    assert.ok([1, 2, 3].includes(sampled.parameters.x));
  }
  const operatorExample = join(outside, 'transpose-copy');
  await cp(
    join(root, 'examples/artifacts/kernel/transpose-copy'),
    operatorExample,
    { recursive: true },
  );
  const sdkWorker = join(operatorExample, 'sdk-fixture-worker.mjs');
  await cp(join(root, 'tests/fixtures/operator-sdk/worker.mjs'), sdkWorker);
  const { chmod } = await import('node:fs/promises');
  await chmod(sdkWorker, 0o755);
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
       import {readFile} from 'node:fs/promises';
       const sdk = await import('arsi-evaluator');
       for (const name of ['Evaluator','parseUserConfig','parseKernelTimingEvidence','auditKernelTimingSample']) assert.equal(typeof sdk[name], 'function');
       const helper = await readFile(new URL('plugins/benchmarks/operator/kernel/runtime/timing_evidence.py', import.meta.resolve('arsi-evaluator')), 'utf8');
       assert.match(helper, /def collect_flow_timing/);`,
    ],
    {
      env: consumerEnv,
      cwd: join(consumer, 'node_modules/arsi'),
      stdio: 'inherit',
      timeout: 30000,
    },
  );
  const previewFixtures = await Promise.all(
    ['paragraphs-and-table.docx', 'pages.pdf'].map(async (path) => ({
      path,
      mode: 420,
      base64: (
        await readFile(join(root, 'tests/fixtures/reflection', path))
      ).toString('base64'),
    })),
  );
  const lifecycleExtension = join(consumer, 'lifecycle-extension');
  await mkdir(lifecycleExtension);
  await writeFile(
    join(lifecycleExtension, 'index.mjs'),
    `
import assert from 'node:assert/strict';
import {defineContract} from 'arsi';
export const lifecycle=[],deliveries=[],admissions=[],applicationDisposals=[];
export let creations=0,disposals=0;
export const contract=defineContract({id:'contract.consumer-worker',input_schema:{type:'object'},output_schema:{type:'object'}});
export function register(registry){
 const unsupported=async()=>{throw Error('The consumer fixture supports only baseline initialization and validation');};
 registry.registerApplication({
  id:'consumer.application',configSchema:{type:'object'},
  async create(_config,factoryCtx){
   factoryCtx.event.on('rsi/experiment-started',event=>lifecycle.push(['started',event.recipeId]));
   factoryCtx.event.on('rsi/experiment-finished',event=>{lifecycle.push(['finished',event.recipeId]);});
   return {baselineRef:null,validations:0};
  },
  actions:{
   async initialize(input,ctx,state){
    const artifact=await ctx.artifacts.putJson({kind:'file-tree',files:[]});
    state.baselineRef=await ctx.recordCandidate(artifact,null);
    return {action:input.action,target:{},capabilities:[],initialCandidateRef:state.baselineRef};
   },
   async validate(input,ctx,state){
    assert.equal(input.parentCandidateRef,state.baselineRef);
    assert.equal(input.artifactRef,(await ctx.readCandidate(state.baselineRef)).artifactRef);
    state.validations++;
    return {action:input.action};
   },
   commit:unsupported,acquire:unsupported,release:unsupported,
  },
  async dispose(state){applicationDisposals.push(state.validations);},
 });
 registry.registerOperation({
  id:'consumer.worker',contract,configSchema:{type:'object',additionalProperties:false},
  async create(_config,factoryCtx){
   assert.deepEqual(_config,{});
   creations++;
   factoryCtx.event.on('consumer/notice',function(event,ctx){
    assert.equal(this.tag,'package');assert.equal(ctx.bindingId,'worker');
    assert.equal(ctx.event,factoryCtx.event);deliveries.push(event.count);
   });
   factoryCtx.event.on('rsi/before-call',async(event,next)=>{admissions.push(event.bindingId);return next();});
   return {async execute(_input,ctx){
    assert.equal(ctx.event,factoryCtx.event);
    const {initialCandidateRef}=await ctx.applicationMetadata();
    const {artifactRef}=await ctx.readCandidate(initialCandidateRef);
    assert.deepEqual(await ctx.application({action:'validate',parentCandidateRef:initialCandidateRef,artifactRef}),{action:'validate'});
    await ctx.event.parallel({tag:'package'},'consumer/notice',{count:1});
    return {};
   },async dispose(){disposals++;}};
  }
 });
}
`,
  );
  await writeFile(
    join(consumer, 'consume.mjs'),
    `
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,realpath,stat,writeFile,mkdir} from 'node:fs/promises';
import {dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import * as publicApi from 'arsi';
import {register,contract,lifecycle,deliveries,admissions,creations,disposals,applicationDisposals} from './lifecycle-extension/index.mjs';
import {createRuntime,Recipe,Policy,Binding,proposerContract,operatorProposerContract,operatorSummarizerContract,gridProposerContract,iterativeProposerContract,RuntimeContext,prepareAgentProject} from 'arsi';
import {RuntimeContext as ContractContext,iterativeProposerContract as ContractsIterativeProposerContract,AgentDeliveryIncompleteError,OperationRejectedError,AgentSessionUnavailableError} from 'arsi/contracts';
assert.equal(typeof publicApi.requestFileEdit,'function');
assert.equal(publicApi.agentConfigSchema.type,'object');
assert.equal(RuntimeContext,ContractContext);
assert.ok(new AgentDeliveryIncompleteError('missing selection') instanceof OperationRejectedError);
assert.ok(new AgentSessionUnavailableError('session expired') instanceof Error);
assert.equal(Object.hasOwn(publicApi.agentContract.input_schema.properties, 'outputSchema'),false);
assert.equal(iterativeProposerContract,ContractsIterativeProposerContract);
assert.equal(Object.hasOwn(publicApi,'validateRecipe'),false);
const packageDirectory=await realpath(${JSON.stringify(join(consumer, 'node_modules/arsi'))});
async function packageResource(path){
 const location=relative(packageDirectory,await realpath(path));
 assert.ok(location!=='..'&&!location.startsWith('..'+sep)&&!isAbsolute(location),'built-in resource resolves within the installed package');
 return path;
}
const context=new RuntimeContext().extend({traceId:'consumer'});
const runtime=await createRuntime({rootDirectory:${JSON.stringify(outside)},context});
for(const [id,template] of [
 ['evaluator.agentbench',{benchmark:'gsm8k',services:{default:{model:'consumer',base_url:'https://consumer.invalid'}}}],
 ['evaluator.inferencebench',{benchmark:'agentx'}],
]){
 const definition=runtime.registry.get(id);
 const config={hardware:'gpu',...template};
 const bind=value=>Binding.resolve({name:'evaluator',registry:runtime.registry,required:definition.contract,override:{declaration:{plugin:id,config:value},directory:${JSON.stringify(outside)}}});
 const binding=bind(config);
 assert.deepEqual(binding.config,config,'installed bindings preserve native fields and instance templates');
 const operation=await definition.create(binding.config,context);
 await operation.dispose();
 await assert.rejects(async()=>{
  const invalid=await definition.create(bind({...config,unsupported:true}).config,context);
  try{
   await invalid.execute({candidateRef:'candidate:consumer',...(id==='evaluator.agentbench'?{taskIds:['task/a']}:{})},context.extend({
    directory:resolve(${JSON.stringify(outside)},'invalid-evaluator'),signal:new AbortController().signal,
    withInstance:async(_candidate,_capability,use)=>use({directory:resolve(${JSON.stringify(outside)},'candidate'),baseUrl:'http://127.0.0.1:8000/v1',model:'candidate'}),
    charge:async()=>{throw new Error('Invalid configuration reached evaluation budget');},
   }));
  }finally{await invalid.dispose();}
 },/configuration.*unsupported/,'installed evaluator delegates validation to its SDK before evaluation');
}
assert.equal(runtime.context.traceId,'consumer');
const standalonePolicy=new Policy({schemaVersion:'rsi.policy/v1',id:'consumer.policy',input_schema:{type:'object'},output_schema:{type:'object'},steps:[],output:{value:7}});
assert.deepEqual(await standalonePolicy.execute({application:{},context:context.extend({signal:new AbortController().signal}),invoke:async()=>{throw new Error('Unexpected plugin call');},checkpoint:async()=>{}}),{value:7},'installed Policy supports direct construction and execution');
try {
 for(const name of ['dsh-harness2','dsh-harness-evolve','dsh-wikiskill','dsh-gepa','parameter-grid','parameter-tpe','parameter-agent']){
  const recipe=await Recipe.load(resolve(${JSON.stringify(outside)},name,'recipe.yaml'),runtime.registry);
  assert.equal(recipe.schemaVersion,'rsi.recipe/v1','installed package resolves example bindings and Policy schemas');
  if(name==='dsh-harness2')assert.equal(recipe.memory.plugin,'memory.agent','installed consumer assembles managed Memory');
  if(name==='dsh-gepa'){
   assert.equal(recipe.policy.id,'policy.gepa');
   assert.equal(recipe.bindings.evolutionProposer.pluginId,'proposer.pareto-evolution','installed consumer assembles built-in GEPA without an extension directory');
  }
  if(name==='parameter-agent'){
   assert.equal(recipe.policy.id,'policy.parameter-agent');
   assert.equal(recipe.bindings.selector.pluginId,'selector.inference');
   assert.equal(recipe.bindings.evaluator.pluginId,'evaluator.inferencebench');
  }
 }
 const installed=new URL('./node_modules/arsi/dist/src/',import.meta.url);
 const {validate}=await import(new URL('shared/schema.js',installed));
 assert.equal(operatorProposerContract.id,'contract.proposer-operator');
 const firstProposal={action:'propose',phase:'static',entryCandidateRef:'entry',baselineMeasurementRef:'baseline',attempt:1,goal:'Improve',analysisRef:null,historyRef:null};
 const repairProposal={action:'repair',phase:'static',failedCandidateRef:'failed',measurementRef:'measurement',analysisRef:'analysis',historyRef:null,attempt:1,repairIndex:1,goal:'Repair'};
 const attemptSummary={action:'summarize',phase:'static',entryCandidateRef:'entry',analysisRef:'analysis',historyRef:null,attempt:1,candidateRefs:['entry'],measurementRefs:[],decisionRef:null,outcome:'no-change',actions:[{action:'propose',status:'no-change',candidateRef:'entry',analysisRef:'analysis',diffRef:null,reasonCode:'no-supported-change',rationale:'Same source'}]};
 for(const action of [firstProposal,repairProposal])validate(operatorProposerContract.input_schema,action,'installed operator action');
 validate(operatorSummarizerContract.input_schema,attemptSummary,'installed summarizer');
 assert.throws(()=>validate(operatorProposerContract.input_schema,attemptSummary));
 assert.throws(()=>validate(operatorProposerContract.input_schema,{...firstProposal,action:'diagnose'}));
 assert.throws(()=>validate(operatorProposerContract.input_schema,{...firstProposal,baselineMeasurementRef:undefined}));
 const operatorDirectory=await realpath(fileURLToPath(new URL('plugins/proposer-operator/',installed)));
 for(const directory of ['knowledge','python','prompts'])await assert.rejects(stat(resolve(operatorDirectory,directory)),{code:'ENOENT'});
 assert.deepEqual(runtime.registry.get('proposer.operator').contract,operatorProposerContract);
 assert.deepEqual(runtime.registry.get('summarizer.operator').contract,operatorSummarizerContract);
 const {prepareDocumentPreviews}=await import(new URL('plugins/shared/agent-editing/document-previews.js',installed));
 const require=createRequire(await realpath(fileURLToPath(new URL('./node_modules/arsi/package.json',import.meta.url))));
 const ExcelJS=require('exceljs');
 const workbook=new ExcelJS.Workbook();workbook.addWorksheet('Consumer').getCell('A1').value={formula:'1+1',result:2};
 const sourceFiles=${JSON.stringify(previewFixtures)};
 sourceFiles.push({path:'consumer.xlsx',mode:420,base64:Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64')});
 const artifactRef=await runtime.manager.artifacts.putJson({kind:'file-tree',files:sourceFiles});
 const previewFiles={};
 const previews=await prepareDocumentPreviews({sources:sourceFiles.map((file,index)=>({artifactRef,path:file.path,pointer:'/files/'+index,access:'delivery'})),files:previewFiles,artifacts:runtime.manager.artifacts,signal:new AbortController().signal});
 assert.deepEqual(previews.map(preview=>preview.inspection),['complete','complete','complete'],'installed parsers extract all supported formats');
 assert.match(JSON.stringify(previewFiles),/Top left/);assert.match(JSON.stringify(previewFiles),/Second page/);assert.match(JSON.stringify(previewFiles),/savedResult/);
 const prompt=fileURLToPath(new URL('plugins/reflection-agent/prompt.md',installed));
 assert.match(await readFile(prompt,'utf8'),/selected plugin/);
 const reviewer=await packageResource(fileURLToPath(new URL('plugins/reflection-agent/reviewer.md',installed)));
 assert.ok((await readFile(reviewer,'utf8')).trim());
 const {createProjectSubagentTool}=await import(new URL('plugins/agent-pi/subagent.js',installed));
 const projectContext=context.extend({callId:'consumer',directory:${JSON.stringify(outside)},artifacts:runtime.manager.artifacts,workspaces:runtime.manager.workspaces});
 const project=await prepareAgentProject(projectContext,'Delegate an inspection.',{},[],[{name:'reviewer',description:'Inspect evidence',prompt:reviewer}]);
 assert.equal((await createProjectSubagentTool(project,async()=>({text:'Consumer finding'}))).name,'subagent','installed delegation tool loads without source checkout resources');
 for(const goal of ['generic','proposer','proposer-office','memory','selector']){
  const goalFile=fileURLToPath(new URL('plugins/reflection-agent/goals/'+goal+'/prompt.md',installed));
  const recipePath=resolve(${JSON.stringify(outside)},'dsh-harness2','recipe.yaml');
  const recipe=(await Recipe.load(recipePath,runtime.registry)).toJSON();
  const configFile=resolve(${JSON.stringify(outside)},'reflection-config-'+goal+'.json');
  await writeFile(configFile,JSON.stringify({trigger:{on:'experiment-end'},evidence:{includeBindings:['selector']},goal:goalFile,targets:{include:{domainProposer:['prompt']}},implementation:{config:{agentRef:'agent'}}}));
  recipe.reflection={configFile};
  const path=resolve(${JSON.stringify(outside)},'reflection-'+goal+'.json');
  await writeFile(path,JSON.stringify(recipe));
  const configuration=(await Recipe.load(path,runtime.registry)).reflection;
  assert.deepEqual(configuration.targets,{domainProposer:{resources:['/prompt']}},'the Recipe grants only its named Reflection resource');
  assert.equal(configuration.goal,await readFile(goalFile,'utf8'),'explicit installed goal selection loads contents');
  assert.equal(await realpath(configuration.config.prompt),await realpath(prompt),'installed generic prompt is the default');
 }
 for(const id of runtime.registry.catalog().policies){
  const path=await packageResource(runtime.registry.policy(id)),policy=await Policy.load(path,runtime.registry);
  assert.equal(policy.toJSON().schemaVersion,'rsi.policy/v1');
  if(id==='policy.gepa'){
   assert.deepEqual(policy.requirements.evolutionProposer,iterativeProposerContract,'installed GEPA Policy uses the shared iterative proposer contract');
   assert.deepEqual(runtime.registry.get('proposer.pareto-evolution').contract,iterativeProposerContract,'installed Pareto evolution proposer uses the shared iterative proposer contract');
   assert.deepEqual(runtime.registry.get('proposer.optuna').contract,iterativeProposerContract,'installed Optuna and Pareto evolution share one iterative proposer contract');
  }else if(id==='policy.harnessEvolve'){
   for(const [name,contract] of [
    ['debugger',publicApi.harnessDebuggerContract],
    ['ledger',publicApi.harnessLedgerContract],
    ['proposer',publicApi.harnessProposerContract],
   ]){
    assert.deepEqual(policy.requirements[name],contract);
    assert.deepEqual(runtime.registry.get(name+'.harness-evolve').contract,contract);
   }
  }else{
   const requirement=policy.requirements.invariantProposer??policy.requirements.proposer;
   assert.deepEqual(requirement,id==='policy.parameter-grid'?gridProposerContract:id==='policy.parameter-optuna'?iterativeProposerContract:id==='policy.operator-search'?operatorProposerContract:proposerContract,'installed Policy and implementation share the public Proposer type');
  }
  assert.deepEqual(runtime.registry.get('proposer.agent').contract,proposerContract);
  for (const module of [policy.defaults.memory,policy.defaults.reflection]) {
    if(module?.configFile)assert.ok((await readFile(await packageResource(resolve(dirname(path),module.configFile)),'utf8')).length);
  }
  const bindings=policy.defaults.bindings??{};
  for(const binding of Object.values(bindings)){
   for(const field of ['prompt','stage1Prompt','stage2Prompt']){
    const prompt=binding.config?.[field];
    if(prompt)assert.ok((await readFile(await packageResource(resolve(dirname(path),prompt)),'utf8')).length);
   }
   for(const skill of binding.config?.skills??[]){
    const resource=await packageResource(resolve(dirname(path),skill));
    assert.ok((await readFile(await packageResource((await stat(resource)).isDirectory()?resolve(resource,'SKILL.md'):resource),'utf8')).length);
   }
  }
  if(id==='policy.operator-search'){
   for(const resource of ['schemas/config.yaml','schemas/result.yaml'])assert.ok((await readFile(await packageResource(resolve(dirname(path),resource)),'utf8')).length);
   assert.deepEqual(policy.requirements.summarizer,operatorSummarizerContract);
   assert.ok((await readFile(await packageResource(resolve(dirname(path),bindings.summarizer.config.promptFile)),'utf8')).trim().length);
   const promptsDirectory=await packageResource(resolve(dirname(path),bindings.proposer.config.promptsDirectory));
   for(const prompt of ['diagnose.md','generate.md','diagnose-metrics.md','generate-metrics.md','repair.md'])assert.ok((await readFile(await packageResource(resolve(promptsDirectory,prompt)),'utf8')).trim().length);
  }
 }
 register(runtime.registry);
 const policyPath=resolve(${JSON.stringify(outside)},'consumer-policy.yaml');
 await writeFile(policyPath,JSON.stringify({
  schemaVersion:'rsi.policy/v1',id:'consumer.policy',input_schema:{type:'object'},output_schema:{type:'object'},
  require:{worker:{contract:contract.id},unused:{contract:contract.id}},
  steps:[{id:'first',type:'invoke',use:'worker',with:{}},{id:'second',type:'invoke',use:'worker',with:{}}],output:{}
 }));
 runtime.registry.registerPolicy('consumer.policy',policyPath);
 const recipePath=resolve(${JSON.stringify(outside)},'consumer-recipe.yaml');
 await writeFile(recipePath,JSON.stringify({
  schemaVersion:'rsi.recipe/v1',id:'consumer.recipe',memory:false,reflection:false,application:{plugin:'consumer.application',config:{}},
  policy:{id:'consumer.policy',config:{},input:{}},budget:{operations:10,elapsedWallMs:10000},
  bindings:{worker:{plugin:'consumer.worker',config:{}},unused:{plugin:'consumer.worker',config:{}}}
 }));
 const experiment=await runtime.manager.run(recipePath,{id:'consumer.experiment'});
 assert.equal(experiment.status,'succeeded');assert.equal(experiment.recipeId,'consumer.recipe');
 assert.equal(creations,1);assert.equal(disposals,1);
 assert.deepEqual(applicationDisposals,[2]);
 assert.deepEqual(deliveries,[1,1]);assert.deepEqual(admissions,['worker','worker']);
 assert.deepEqual(lifecycle,[['started','consumer.recipe'],['finished','consumer.recipe']]);
}finally{await runtime.dispose();}
console.log('Installed resources and managed ctx.event subscriptions, publishing, lazy creation and recipeId passed.');
`,
  );
  execFileSync(process.execPath, [join(consumer, 'consume.mjs')], {
    env: consumerEnv,
    cwd: outside,
    stdio: 'inherit',
    timeout: 30000,
  });
  const installedCleanup = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [command, 'cleanup', '--plugin-dir', lifecycleExtension, ...args],
        {
          env: consumerEnv,
          cwd: outside,
          encoding: 'utf8',
          timeout: 30000,
        },
      ),
    );
  const experimentId = 'consumer.experiment';
  for (const dryRun of [true, false]) {
    assert.deepEqual(
      installedCleanup(experimentId, ...(dryRun ? ['--dry-run'] : [])),
      {
        experimentId,
        dryRun,
        results: [],
      },
    );
    assert.deepEqual(installedCleanup(...(dryRun ? [] : ['--all'])), {
      dryRun,
      experiments: [
        { experimentId, status: dryRun ? 'preview' : 'complete', results: [] },
      ],
    });
  }
  console.log(
    'Installed CLI preview and cleanup passed for a single experiment and its workspace.',
  );
  run(
    [
      'add',
      '-D',
      `@deepseek-ai/cordis@${manifest.dependencies['@deepseek-ai/cordis']}`,
    ],
    consumer,
  );
  await writeFile(
    join(consumer, 'events-consumer.ts'),
    `
import type { Context, Events } from '@deepseek-ai/cordis';
import { Registry } from 'arsi';
import { defineContract, RuntimeContext, type JsonObject, type Operation, type OperationDefinition, type EventPipeline, type OperatorbenchInput, type OperatorbenchOutput, type OperatorProposerInput, type OperatorProposerOutput, type OperatorSummarizerInput, type OperatorSummarizerOutput, type MetricSelectorOutput, type BindingDeclaration } from 'arsi/contracts';
export const configuredBinding: BindingDeclaration = { plugin: 'consumer.worker', config: {} };
declare module 'arsi/contracts' {
 interface RuntimeContext { traceId?: string; }
}
const base=new RuntimeContext().extend({traceId:'consumer',local:1});
const child=base.extend({traceId:'child'});
const inherited:number=child.local;
const trace:string|undefined=child.traceId;
void inherited;void trace;
declare module '@deepseek-ai/cordis' {
 interface Events {
  'consumer/notice'(this: { tag: string }, event: { count: number }): void;
  'consumer/wait'(label: string): Promise<void>;
  'consumer/choice'(label: string): string | false | undefined;
  'consumer/chain'(value: number, next: () => Promise<number>): Promise<number>;
 }
}
type Equal<A,B>=(<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2)?true:false;
type Check<T extends true>=T;
declare const pipeline:EventPipeline;
type Notice=Parameters<typeof pipeline.on<'consumer/notice'>>[1];
export type PublicChecks=[
 Check<Equal<OperatorbenchInput,{action:'evaluate';candidateRef:string;caseIds:string[]}|{action:'profile';candidateRef:string;caseIds:string[];assessmentMeasurementRef:string}>>,
 Check<Equal<OperatorbenchOutput,{action:'evaluate';measurementRef:string}|{action:'profile';measurementRef:string;collectionStatus:'completed'|'unavailable'}>>,
 Check<Equal<OperatorProposerInput['action'],'propose'|'repair'>>,
 Check<Equal<OperatorProposerOutput['action'],'propose'|'repair'>>,
 Check<Equal<OperatorSummarizerInput['actions'],OperatorProposerOutput[]>>,
 Check<Equal<OperatorSummarizerOutput['historyRef'],string>>,
 Check<Equal<Extract<OperatorProposerInput,{action:'propose';phase:'static'}>['baselineMeasurementRef'],string>>,
 Check<Equal<Extract<OperatorProposerOutput,{action:'propose';status:'created'}>['diffRef'],string>>,
 Check<Equal<MetricSelectorOutput['candidateValue'],number|null>>,
 Check<Equal<Parameters<Notice>[0],{count:number}>>,
 Check<Equal<Parameters<Notice>[1],RuntimeContext>>,
 Check<Equal<ThisParameterType<Notice>,{tag:string}>>,
 Check<Equal<ReturnType<Notice>,ReturnType<Events['consumer/notice']>>>,
 Check<Equal<RuntimeContext['event'],EventPipeline>>,
 Check<Equal<Parameters<RuntimeContext['invoke']>,[binding:string,input:import('arsi/contracts').JsonValue]>>
];
export const definition:OperationDefinition<JsonObject,JsonObject,{prefix:string}>={
 id:'consumer.typed-events',
 contract:defineContract({id:'contract.consumer-events',input_schema:{type:'object'},output_schema:{type:'object'}}),
 configSchema:{type:'object'},
 async create(config,services){
  const instance:Operation<JsonObject,JsonObject>={async execute(input){return input;},async dispose(){}};
  services.event.on('consumer/notice',function(event,context){const trace:string|undefined=context.traceId;void trace;if(!config.prefix||!context.callId||!this.tag||event.count<0)throw new Error('Invalid listener state');});
  services.event.on('rsi/before-experiment',async()=>undefined);
  services.event.on('rsi/before-call',async(_event,next)=>next());
  services.event.emit({tag:'publisher'},'consumer/notice',{count:1});
  await services.event.parallel('consumer/wait','parallel');
  await services.event.serial('consumer/choice','serial');
  const decision:string|false|undefined=services.event.bail('consumer/choice','bail');
  const result:number=await services.event.waterfall('consumer/chain',1,async()=>2);
  void decision;void result;
  return instance;
 },
};
new Registry().registerOperation(definition);
`,
  );
  await writeFile(
    join(consumer, 'contracts-consumer.ts'),
    `
import { RuntimeContext, type OperationDefinition } from 'arsi/contracts';
import type { ApplicationActions, ApplicationDefinition, IterativeProposerInput, IterativeProposerOutput, Registry } from 'arsi';
import type { ApplicationActions as ContractApplicationActions, ApplicationDefinition as ContractApplicationDefinition } from 'arsi/contracts';
import type { IterativeProposerInput as ContractIterativeProposerInput, IterativeProposerOutput as ContractIterativeProposerOutput } from 'arsi/contracts';
import { runtimeEvolutionFileSchema, type RuntimeEvolutionTrigger, type RuntimeEvolutionDeclaration } from 'arsi';
import { runtimeEvolutionDeclarationSchema, runtimeEvolutionNames, runtimeEvolutionTriggerSchema } from 'arsi/contracts';
export const evolutionSchemas = [runtimeEvolutionFileSchema('reflection'), runtimeEvolutionDeclarationSchema, runtimeEvolutionNames, runtimeEvolutionTriggerSchema];
import type { RecipeDeclaration, ReflectionConfiguration, RuntimeEvolutionEvidenceView, MemoryActivatedEvent, MemoryOutput } from 'arsi/contracts';
export const reflectionFile:ReflectionConfiguration={targets:{include:{proposer:['prompt']}}};
export function readTrainingFiles(context:RuntimeContext,refs:string[]) {
 const view:RuntimeEvolutionEvidenceView='training';
 return context.readEvidence(refs,{view,format:'files'});
}
export const trigger: RuntimeEvolutionTrigger = { on:'loop-iteration',every:1 };
export const memory:RuntimeEvolutionDeclaration = { configFile:'./memory.yaml' };
export const reflection:RuntimeEvolutionDeclaration = true;
export const modules:Pick<RecipeDeclaration,'memory'|'reflection'>={memory,reflection};
export function retain(event:MemoryActivatedEvent):string { return event.memoryVersionRef; }
export const proposal:MemoryOutput = {status:'updated', resourceRef:'a',changeRef:'b',reason:'saved'};
declare module 'arsi/contracts' {
 interface RuntimeContext { contractsOnlyTrace?: string; }
}
const context=new RuntimeContext().extend({contractsOnlyTrace:'consumer'});
const signal:AbortSignal=context.signal;
const result:Promise<import('arsi/contracts').JsonValue>=context.invoke('worker',{});
void signal;void result;
export function checkIterativeProposerInput(candidateRef:string,feedbackTaskIds:string[],selectionTaskIds:string[]):IterativeProposerInput {
 const input:ContractIterativeProposerInput={action:'initialize',parent:candidateRef,feedbackTaskIds,selectionTaskIds};
 return input;
}
export function checkIterativeProposerOutput(output:IterativeProposerOutput):ContractIterativeProposerOutput {
 return output;
}
type ApplicationConfig={baseline:string};
export function registerApplication(registry:Registry,actions:ApplicationActions<ApplicationConfig>):void {
 const contractActions:ContractApplicationActions<ApplicationConfig>=actions;
 const definition:ApplicationDefinition<ApplicationConfig,ApplicationConfig>={
  id:'consumer.typed-application',configSchema:{type:'object'},async create(config){return config;},actions:contractActions,
 };
 const contractDefinition:ContractApplicationDefinition<ApplicationConfig,ApplicationConfig>=definition;
 registry.registerApplication(contractDefinition);
}
export function checkOperation(definition:OperationDefinition):void {
 const operation=definition.create({},context);
 void operation;
}
export function checkExecution(context:Parameters<OperationDefinition['create']>[1]):void {
 const trace:string|undefined=context.contractsOnlyTrace;
 void trace;
 context.event.on('rsi/call-succeeded',(_event,scope)=>{
  const inherited:string|undefined=scope.contractsOnlyTrace;
  const signal:AbortSignal=scope.signal;
  void inherited;void signal;
 });
}
`,
  );
  await writeFile(
    join(consumer, 'doctor-consumer.ts'),
    `
import {proposerContract,type RuntimeContext,type Operation,type OperationDefinition,type ProposerInput,type ProposerOutput,type OperationDoctor,type DoctorContext,type DoctorRule} from 'arsi/contracts';
import {type OperationDoctor as RootOperationDoctor,type DoctorRule as RootDoctorRule} from 'arsi';
type Config={inputFile:string};
export const checkCustom:OperationDoctor<Config>=(context:DoctorContext<Config>):DoctorRule[]=>{
 const path:string=context.binding.config.inputFile;
 const step:RootDoctorRule={id:'input',check:signal=>{signal.throwIfAborted();return Boolean(path);},reason:'Correct inputFile.'};
 return [step];
};
const rootDoctor:RootOperationDoctor<Config>=checkCustom;void rootDoctor;
async function createCustom(_config:Config, ctx:RuntimeContext<Config>):Promise<Operation<ProposerInput,ProposerOutput>> {
 ctx.event.on('rsi/doctor', checkCustom);
 ctx.event.on('rsi/cleanup', ({bindingId, dryRun}) => [{key: bindingId, status: dryRun ? 'preview' : 'complete'}]);
 return {async execute(input){return{status:'no-change',candidateRef:input.parent,diffRef:null,rationale:'fixture'};},async dispose(){}};
}
export const doctorDefinition:OperationDefinition<ProposerInput,ProposerOutput,Config>={
 id:'proposer.custom',contract:proposerContract,configSchema:{type:'object'},create:createCustom,
};
export function register(registry: import('arsi').Registry): void {
 registry.registerOperation(doctorDefinition);
}
`,
  );
  const compiler = join(root, 'node_modules/typescript/bin/tsc');
  const compileArgs = [
    '--noEmit',
    '--strict',
    '--target',
    'ES2022',
    '--module',
    'NodeNext',
    '--moduleResolution',
    'NodeNext',
    '--skipLibCheck',
  ];
  for (const file of [
    'contracts-consumer.ts',
    'events-consumer.ts',
    'doctor-consumer.ts',
  ]) {
    execFileSync(process.execPath, [compiler, ...compileArgs, file], {
      env: consumerEnv,
      cwd: consumer,
      stdio: 'inherit',
      timeout: 30000,
    });
  }
  const invalidConsumers = {
    'unknown-event': `services.event.emit('consumer/missing', {});`,
    'event-payload': `services.event.emit({tag:'publisher'}, 'consumer/notice', {count:'wrong'});`,
    'event-this': `services.event.emit({tag:1}, 'consumer/notice', {count:1});`,
    'definition-listeners': `import {definition} from './events-consumer.js'; const invalid:typeof definition={...definition,listeners:{}};void invalid;`,
    'definition-doctor': `import {doctorDefinition,checkCustom} from './doctor-consumer.js';const invalid:typeof doctorDefinition={...doctorDefinition,doctor:checkCustom};void invalid;`,
    'doctor-result': `services.event.on('rsi/doctor',()=>42);`,
    'doctor-legacy-report': `services.event.on('rsi/doctor',()=>({checks:[]}));`,
    'doctor-predicate-result': `services.event.on('rsi/doctor',()=>[{id:'input',check:()=>42,reason:'Correct input.'}]);`,
    'listener-context': `services.event.on('consumer/notice',(_event,context:string)=>{void context;});`,
    'serial-return': `services.event.on('rsi/before-experiment',()=>true);`,
    'admission-return': `services.event.on('rsi/before-call',async()=>({kind:'invalid'}));`,
    'context-extension': `services.extend({traceId:123});`,
    'context-signal': `services.extend({signal:'invalid'});`,
    'unbound-context-service': `const invoke=services.invoke;invoke('worker',{});`,
  };
  for (const [name, source] of Object.entries(invalidConsumers)) {
    const file = `invalid-${name}.ts`;
    await writeFile(
      join(consumer, file),
      `import './events-consumer.js';import type {RuntimeContext} from 'arsi/contracts';declare const services:RuntimeContext;${source}\n`,
    );
    let diagnostics = '';
    try {
      execFileSync(process.execPath, [compiler, ...compileArgs, file], {
        env: consumerEnv,
        cwd: consumer,
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 30000,
      });
      assert.fail(`${name} unexpectedly passed public type checking`);
    } catch (error) {
      if (!('stdout' in error)) throw error;
      diagnostics = String(error.stdout);
    }
    assert.match(
      diagnostics,
      /error TS(?:2322|2345|2353|2684|2769)/,
      `${name} fails at the public context or event contract`,
    );
  }
  console.log(
    'Installed doctor event types, result checks and definition field rejection passed.',
  );
  await checkOperatorConsumer(consumer, operatorExample);
  console.log(
    'Package consumption passed: isolated tarball install, executable, catalog, Recipe validation, operator search with external retrieval resources, operator contracts and public context/event/kernel/operator typing.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
