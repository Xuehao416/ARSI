import {
  closeSync,
  constants,
  fchownSync,
  fstatSync,
  lstatSync,
  openSync,
  writeFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const name = 'evolve-base';
export const inject = ['systemPrompt', 'tools'];
const root = fileURLToPath(new URL('.', import.meta.url));
const load = createRequire(import.meta.url);
const pre = 'tools/pre-execute',
  post = 'tools/post-execute';

function auditWriter() {
  const directory =
    process.env.ARSI_AGENT_OUTPUT_DIR || process.env.EVALUATOR_DSH_OUTPUT_DIR;
  let count = 0,
    bytes = 0,
    stopped = false,
    ownerChecked = false;
  const marker =
    JSON.stringify({ event: 'audit_truncated', dropped: true }) + '\n';
  const path = directory && join(directory, 'runtime-events.jsonl');
  if (path && existsSync(path)) {
    try {
      bytes = statSync(path).size;
      if (bytes >= 512 * 1024) stopped = true;
      else {
        const prior = readFileSync(path, 'utf8');
        count = prior.split('\n').length - 1;
        stopped = count >= 2000 || prior.endsWith(marker);
      }
    } catch {
      stopped = true;
    }
  }
  return (record) => {
    if (!path || stopped) return;
    try {
      let line =
        JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n';
      if (
        count >= 1999 ||
        bytes + Buffer.byteLength(line) + Buffer.byteLength(marker) > 512 * 1024
      ) {
        line = marker;
        stopped = true;
      }
      const fd = openSync(
        path,
        constants.O_WRONLY |
          constants.O_APPEND |
          constants.O_CREAT |
          (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        if (!ownerChecked) {
          const file = fstatSync(fd),
            owner = lstatSync(directory);
          if (!file.isFile() || file.nlink !== 1 || !owner.isDirectory())
            throw new Error('Invalid audit destination');
          // A container can run as root while its bind-mounted output belongs to the host evaluator.
          if (
            process.getuid?.() === 0 &&
            (file.uid !== owner.uid || file.gid !== owner.gid)
          )
            fchownSync(fd, owner.uid, owner.gid);
          ownerChecked = true;
        }
        writeFileSync(fd, line);
      } finally {
        closeSync(fd);
      }
      count++;
      bytes += Buffer.byteLength(line);
    } catch {
      stopped = true;
    }
  };
}
function entries(directory) {
  return existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )
    : [];
}
function installHook(ctx, mod, record) {
  if (
    typeof mod.handle !== 'function' ||
    !Array.isArray(mod.events) ||
    !mod.events.length ||
    mod.events.some((event) => event !== pre && event !== post) ||
    new Set(mod.events).size !== mod.events.length
  )
    throw new Error('Expected handle and supported, unique events');
  const cleanups = [];
  try {
    for (const event of mod.events) {
      cleanups.push(
        ctx.on(event, async (exec, ...rest) => {
          const next = rest.at(-1);
          const meta = { callId: String(exec.callId), tool: exec.name };
          record('triggered', meta);
          let decision;
          try {
            decision = await mod.handle({
              event,
              tool: exec.name,
              callId: exec.callId,
              args: exec.arguments,
              signal: exec.signal,
              ...(event === post ? { result: rest[0] } : {}),
            });
            if (
              decision?.decision === 'deny' &&
              typeof decision.reason === 'string'
            ) {
              record('deny', {
                ...meta,
                decision: 'deny',
                reason: decision.reason.slice(0, 512),
              });
              return event === pre
                ? { kind: 'deny', reason: decision.reason }
                : {
                    kind: 'block',
                    feedback: [{ type: 'text', text: decision.reason }],
                  };
            }
            if (
              event === post &&
              decision?.decision === 'modify' &&
              typeof decision.text === 'string'
            ) {
              record('modify', { ...meta, decision: 'modify' });
            } else if (decision?.decision === 'allow') {
              record('allow', { ...meta, decision: 'allow' });
            } else throw new Error('Invalid hook decision');
          } catch (error) {
            record('error_fallback_allow', {
              ...meta,
              error: String(error).slice(0, 512),
            });
            return next();
          }
          // Always delegate once. Preserve downstream blocks and result replacements.
          const downstream = await next();
          if (
            decision.decision === 'modify' &&
            downstream.kind === 'accept' &&
            downstream.content === undefined &&
            downstream.value === undefined
          )
            return {
              ...downstream,
              content: [{ type: 'text', text: decision.text }],
            };
          return downstream;
        }),
      );
    }
  } catch (error) {
    for (const dispose of cleanups.reverse()) dispose();
    throw error;
  }
  return () => {
    for (const dispose of cleanups) dispose();
  };
}
function installTool(ctx, mod, record) {
  const spec = mod.toolSpec;
  if (
    typeof mod.execute !== 'function' ||
    typeof spec?.name !== 'string' ||
    typeof spec.description !== 'string' ||
    spec.parameters?.type !== 'object'
  )
    throw new Error('Expected toolSpec and execute');
  return ctx.tools.register({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const meta = { callId: String(exec.callId), tool: spec.name };
      record('triggered', meta);
      try {
        const value = await mod.execute(args, {
          callId: exec.callId,
          signal: exec.signal,
        });
        if (typeof value !== 'string')
          throw new Error('Expected a text result');
        record('completed', meta);
        return value;
      } catch (error) {
        if (exec.signal?.aborted) throw error;
        const message = String(error).slice(0, 512);
        record('error', { ...meta, error: message });
        return JSON.stringify({ error: message });
      }
    },
  });
}
export function apply(ctx) {
  const audit = auditWriter();
  for (const [index, area] of ['prompts', 'skills', 'memory'].entries()) {
    const dir = join(root, area);
    const sections = [];
    for (const entry of entries(dir)) {
      if (
        area === 'skills'
          ? !entry.isDirectory()
          : !entry.isFile() || !entry.name.endsWith('.md')
      )
        continue;
      const path =
        area === 'skills'
          ? join(dir, entry.name, 'SKILL.md')
          : join(dir, entry.name);
      try {
        sections.push(readFileSync(path, 'utf8'));
      } catch (error) {
        audit({
          kind: area,
          event: 'load_error',
          componentId: entry.name,
          error: String(error).slice(0, 512),
        });
      }
    }
    if (sections.length)
      ctx.systemPrompt.section({
        name: 'evolve:' + area,
        order: 3300 + index,
        interpolate: false,
        text: sections.join('\n\n'),
      });
  }
  const seen = new Set();
  for (const kind of ['hook', 'tool']) {
    const dir = join(root, kind + 's');
    for (const entry of entries(dir)) {
      if (!entry.isFile() || !/\.m?js$/.test(entry.name)) continue;
      const path = kind + 's/' + entry.name;
      let componentId = path;
      const record = (event, fields = {}) =>
        audit({ kind, componentId, path, event, ...fields });
      try {
        const mod = load(join(dir, entry.name));
        if (typeof mod.id !== 'string' || !mod.id.trim() || seen.has(mod.id))
          throw new Error('Missing or duplicate component id');
        componentId = mod.id;
        const cleanup =
          kind === 'hook'
            ? installHook(ctx, mod, record)
            : installTool(ctx, mod, record);
        ctx.effect(() => cleanup);
        seen.add(componentId);
        record('loaded');
      } catch (error) {
        record('load_error', { error: String(error).slice(0, 512) });
      }
    }
  }
}
