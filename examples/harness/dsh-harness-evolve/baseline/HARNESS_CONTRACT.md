# DSH harness editing contract

This baseline loads one DSH plugin from `plugins/evolve-base/`.
Read the Target in `context/input.json` for authorized operations and size limits.
All component paths below are relative to that plugin directory.
Paths in the change manifest are relative to the candidate root.

## Editable components

| Component | Files                       | Use                                             |
| --------- | --------------------------- | ----------------------------------------------- |
| prompt    | `prompts/baseline.md`       | Instructions shared by all tasks                |
| skill     | `skills/<name>/SKILL.md`    | A named procedure with conditions for using it  |
| memory    | `memory/*.md`               | Static experience included in the system prompt |
| hook      | `hooks/*.js`, `hooks/*.mjs` | Middleware for native DSH tool events           |
| tool      | `tools/*.js`, `tools/*.mjs` | An additional callable DSH tool                 |

Keep the contract, loader, Bundle metadata and package manifests unchanged.
The Target allows up to ten changed files and 131072 changed bytes.
A single edit may touch several component layers.

## Text components

The loader reads Markdown as UTF-8 text.
It installs three system prompt sections in this order.

1. `evolve:prompts` contains the baseline instructions.
2. `evolve:skills` contains the contents of each named skill.
3. `evolve:memory` contains the static memory files.

Within each section files or skill directories are ordered by name.
Prompt interpolation is disabled.
Instructions in these files are visible to the agent under evaluation.

A skill needs valid YAML frontmatter, a name, a description and a nonempty body.
The example below shows the required structure.

```markdown
---
name: inspect-report
description: Check a completed report before delivery.
---

Open the saved report and verify the requested sections.
```

For memory, write knowledge that applies across tasks.
These files do not maintain mutable state between rollouts.
Only edit `prompts/baseline.md` when changing the common prompt.

## JavaScript modules

The plugin package uses ESM.
The loader registers hooks first and tools second, in filename order within each directory.
It synchronously loads named exports through Node's `createRequire`.
An exported handler or tool can still do asynchronous work when it is invoked.

- Use a stable nonempty string `id` that is unique among registered hooks and tools.
- Put a slot module directly inside its declared directory.
- Use literal module specifiers.
- Keep relative imports inside the owning plugin and reference an existing file.
- Refer to Node built-ins using the `node:` prefix.
- External packages must appear in this plugin's `dependencies` or `peerDependencies`.
- Keep initialization synchronous. A module graph with top-level await cannot load here.
- Avoid subprocesses, background work and filesystem writes during registration.
- Keep implementation details out of tool output when they may expose credentials or private data.

The Application statically checks syntax, module references and required slot exports.
DSH checks actual export values when it loads the candidate in the evaluation environment.

## Hook interface

Export `id`, `events` and `handle`.
The events array selects at least one supported event, with each name present once.
A handler receives a single object. It returns a decision or a promise of a decision.

| Field    | Meaning                                        |
| -------- | ---------------------------------------------- |
| `event`  | `tools/pre-execute` or `tools/post-execute`    |
| `tool`   | Native name of the invoked tool                |
| `args`   | Arguments for that invocation                  |
| `callId` | Identifier for this call                       |
| `signal` | Cancellation signal for this invocation        |
| `result` | Native result, available during post-execution |

| Stage       | Decision                             | Effect                                                                            |
| ----------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| Pre or post | `{decision: 'allow'}`                | Continue the middleware chain                                                     |
| Pre         | `{decision: 'deny', reason: string}` | Prevent the call and provide the reason                                           |
| Post        | `{decision: 'deny', reason: string}` | Block the result and provide feedback                                             |
| Post        | `{decision: 'modify', text: string}` | Replace model-facing text when downstream accepts without supplying a replacement |

A post-execution decision cannot undo an operation that has already run.
Return `allow` for tools outside the handler's scope.
The loader delegates to downstream handlers and preserves their explicit blocks or replacements.
It registers cleanup with Cordis when installing each component.

### Minimal hook

```js
export const id = 'observe-tools';
export const events = ['tools/pre-execute'];
export function handle() {
  return { decision: 'allow' };
}
```

## Tool interface

Export `id`, `toolSpec` and `execute`.
The component ID identifies the implementation in audit records.
The tool name identifies the callable capability in DSH.

| Export or field          | Required value                                |
| ------------------------ | --------------------------------------------- |
| `id`                     | Unique nonempty string                        |
| `toolSpec.name`          | Native callable tool name                     |
| `toolSpec.description`   | A description of when and how to use the tool |
| `toolSpec.parameters`    | JSON Schema with an object root               |
| `execute(args, context)` | Text result or promise of text                |

The execution context supplies `callId` and `signal`.
Honor the signal in asynchronous operations.
The loader renders a returned string as a text result.
If the input is structured, format the intended result before returning it.

### Minimal tool

```js
export const id = 'format-checklist';
export const toolSpec = {
  name: 'format_checklist',
  description: 'Format a list of verification steps.',
  parameters: {
    type: 'object',
    properties: { steps: { type: 'array', items: { type: 'string' } } },
    required: ['steps'],
  },
};
export function execute({ steps }) {
  return steps.map((step) => '[ ] ' + step).join('\n');
}
```

## Audit and failure behavior

When available, the loader uses the directory supplied by `ARSI_AGENT_OUTPUT_DIR`,
falling back to `EVALUATOR_DSH_OUTPUT_DIR`. It appends `runtime-events.jsonl` there.
The evaluator archives that file alongside the trajectory.
A missing output directory leaves the rollout without component audit evidence.

| Event                     | Interpretation                                       |
| ------------------------- | ---------------------------------------------------- |
| `loaded`                  | The loader registered this hook or tool              |
| `load_error`              | The component failed to import, validate or register |
| `triggered`               | A registered hook or tool received an invocation     |
| `allow`, `deny`, `modify` | The hook returned the recorded decision              |
| `error_fallback_allow`    | A handler failed and the loader delegated            |
| `completed`               | A tool returned its text result                      |
| `error`                   | A tool failed and the caller received error text     |
| `audit_truncated`         | The event or byte limit was reached                  |

Audit records carry the component ID and slot path when known.
Invocation records also identify the native tool and call.
The log is bounded to 2000 records and 512 KiB, including the truncation marker.
A missing or truncated log limits conclusions about component usage.
A loaded component can receive zero calls.
A trigger alone does not establish that a change improved the task outcome.
