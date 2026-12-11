import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';

export type ComponentActivity = {
  componentId: string;
  path: string;
  loaded: number;
  triggered: number;
  error_fallback: number;
  load_error: number;
  error: number;
};
export type TaskAudit = {
  taskId: string;
  measurementRef: string;
  attemptId: string | null;
  available: boolean;
  truncated: boolean;
  malformed: number;
  components: ComponentActivity[];
};
type TextSpan = { startLine: number; text: string };
type ToolAttachment = { seq: number | null; callId: string };
type ExecutionFile = {
  sourceArtifactRef: string | null;
  sourcePointer: string | null;
  sourceSizeBytes: number | null;
  sourceIntegrity: string;
  sourceTruncated: boolean;
  redacted: boolean;
  inspection: 'text' | 'uninspected' | 'unavailable';
  excerpted: boolean;
  toolResult: ToolAttachment | null;
  spans: TextSpan[];
};
export type TrainingTrace = {
  taskId: string;
  measurementRef: string;
  attemptId: string | null;
  audit: TaskAudit;
  files: Record<string, ExecutionFile>;
};
type CapturedFile = {
  file: ExecutionFile;
  text: string;
  maxEvents: number;
};

export function executionEvent(line: string): JsonObject {
  try {
    return object(JSON.parse(line));
  } catch {
    return {};
  }
}

export function eventData(event: JsonObject): JsonObject {
  return event.data &&
    typeof event.data === 'object' &&
    !Array.isArray(event.data)
    ? event.data
    : event;
}

export function toolAttachmentPath(event: JsonObject): string | null {
  if (event.type !== 'tool_result' && event.type !== 'tool-result') return null;
  const { resultRef } = eventData(event);
  if (typeof resultRef !== 'string') return null;
  const parts = resultRef.split('/');
  return parts.at(-2) === 'tool-outputs' && parts.at(-1)
    ? parts.slice(-2).join('/')
    : null;
}

function linkToolAttachments(
  files: Map<string, CapturedFile>,
  timeline: CapturedFile | undefined,
): void {
  if (!timeline) return;
  for (const line of timeline.text.split('\n')) {
    if (!line.includes('"resultRef"')) continue;
    const event = executionEvent(line);
    const path = toolAttachmentPath(event);
    const target = path && files.get(path);
    const { callId } = eventData(event);
    if (target && typeof callId === 'string' && callId) {
      target.file.toolResult = {
        callId,
        seq:
          typeof event.seq === 'number' && Number.isSafeInteger(event.seq)
            ? event.seq
            : null,
      };
    }
  }
}

function scrub(value: JsonValue): JsonValue | undefined {
  if (Array.isArray(value))
    return value.flatMap((item) => {
      const clean = scrub(item);
      return clean === undefined ? [] : [clean];
    });
  if (value === null || typeof value !== 'object') return value;
  if (
    ['thinking', 'reasoning', 'thinking_delta', 'reasoning_delta'].includes(
      String(value.type),
    )
  )
    return undefined;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) => {
      if (
        [
          'reasoning',
          'thinking',
          'reasoning_content',
          'thinkingSignature',
        ].includes(key)
      )
        return [];
      const clean = scrub(child);
      return clean === undefined ? [] : [[key, clean]];
    }),
  );
}

function trajectory(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) return '';
      try {
        const event = scrub(JSON.parse(line));
        return event === undefined ? '' : JSON.stringify(event);
      } catch {
        return '';
      }
    })
    .join('\n');
}

function utf8Slice(bytes: Buffer, start: number, end: number): string {
  while (start < end && (bytes[start]! & 0xc0) === 0x80) start++;
  while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80)
    end--;
  return bytes.subarray(start, end).toString('utf8');
}

function excerpt(text: string, budget: number): TextSpan[] {
  if (!budget || !text.trim()) return [];
  const bytes = Buffer.from(text);
  if (bytes.length <= budget) return [{ startLine: 1, text }];
  const head = utf8Slice(bytes, 0, Math.ceil(budget / 2));
  const tail = utf8Slice(
    bytes,
    bytes.length - (budget - Buffer.byteLength(head)),
    bytes.length,
  );
  return [
    ...(head ? [{ startLine: 1, text: head }] : []),
    ...(tail
      ? [
          {
            startLine: text.split('\n').length - tail.split('\n').length + 1,
            text: tail,
          },
        ]
      : []),
  ];
}

function eventPriority(event: JsonObject): number {
  const { status, isError } = eventData(event);
  if (
    ['deny', 'load_error', 'error', 'error_fallback_allow'].includes(
      String(event.event),
    ) ||
    ['error', 'failed', 'denied'].includes(String(status)) ||
    isError === true
  )
    return 0;
  if (
    toolAttachmentPath(event) ||
    event.type === 'tool_call' ||
    event.type === 'end' ||
    event.event === 'audit_truncated'
  )
    return 1;
  return event.type === 'tool_result' || event.type === 'text' ? 2 : 3;
}

// Keep complete events from across the recording when excerpts are needed.
// Audit decisions and tool errors take priority over routine telemetry.
function eventExcerpt(
  text: string,
  budget: number,
  maxEvents: number,
): TextSpan[] {
  if (!budget || !maxEvents || !text.trim()) return [];
  if (Buffer.byteLength(text) <= budget && text.split('\n').length <= maxEvents)
    return [{ startLine: 1, text }];
  const events = text.split('\n').flatMap((line, index) =>
    line.trim()
      ? [
          {
            startLine: index + 1,
            text: line,
            size: Buffer.byteLength(line),
            priority: eventPriority(executionEvent(line)),
          },
        ]
      : [],
  );
  let remaining = budget;
  const spans: TextSpan[] = [];
  for (const event of events.sort(
    (a, b) => a.priority - b.priority || a.size - b.size,
  )) {
    if (spans.length >= maxEvents) break;
    if (event.size > remaining) continue;
    spans.push({ startLine: event.startLine, text: event.text });
    remaining -= event.size;
  }
  return spans.sort((a, b) => a.startLine - b.startLine);
}

// Small files release unused capacity. Tool attachments get a separate share so
// a long event stream cannot turn an available full result into a missing source.
function boundFiles(files: Map<string, CapturedFile>, limit: number): void {
  const entries = [...files.entries()].filter(([, entry]) => entry.text.trim());
  const tools = entries.filter(([path]) => path.startsWith('tool-outputs/'));
  const rest = entries.filter(([path]) => !path.startsWith('tool-outputs/'));
  const size = (items: typeof entries) =>
    items.reduce((sum, [, entry]) => sum + Buffer.byteLength(entry.text), 0);
  function assign(items: typeof entries, budget: number): number {
    items.sort(
      ([, a], [, b]) => Buffer.byteLength(a.text) - Buffer.byteLength(b.text),
    );
    let used = 0;
    for (const [i, [path, entry]] of items.entries()) {
      const share = Math.floor((budget - used) / (items.length - i));
      const audit = path === 'runtime-events.jsonl';
      entry.file.spans =
        audit || path === 'trajectory.jsonl' || path === 'session.jsonl'
          ? eventExcerpt(
              entry.text,
              audit ? Math.min(share, Math.ceil(limit / 8)) : share,
              entry.maxEvents,
            )
          : excerpt(entry.text, share);
      const provided = entry.file.spans.reduce(
        (sum, part) => sum + Buffer.byteLength(part.text),
        0,
      );
      used += provided;
      entry.file.excerpted = provided < Buffer.byteLength(entry.text);
    }
    return used;
  }
  const toolBudget = Math.min(
    size(tools),
    Math.max(Math.floor(limit / 3), limit - size(rest)),
  );
  const used = assign(rest, limit - toolBudget);
  assign(tools, limit - used);
}

function addAudit(audit: TaskAudit, text: string): void {
  audit.available = true;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let value: JsonObject;
    try {
      value = object(JSON.parse(line));
    } catch {
      audit.malformed++;
      continue;
    }
    if (value.event === 'audit_truncated') {
      audit.truncated = true;
      continue;
    }
    if (
      typeof value.componentId !== 'string' ||
      typeof value.event !== 'string'
    ) {
      audit.malformed++;
      continue;
    }
    let component = audit.components.find(
      (c) => c.componentId === value.componentId,
    );
    if (!component) {
      component = {
        componentId: value.componentId,
        path: typeof value.path === 'string' ? value.path : '',
        loaded: 0,
        triggered: 0,
        load_error: 0,
        error_fallback: 0,
        error: 0,
      };
      audit.components.push(component);
    }
    switch (value.event) {
      case 'loaded':
      case 'triggered':
      case 'load_error':
      case 'error':
        component[value.event]++;
        break;
      case 'error_fallback_allow':
        component.error_fallback++;
        break;
    }
  }
}

type Attempt = { trace: TrainingTrace; captured: Map<string, CapturedFile> };

function capture(
  attempt: Attempt,
  entry: JsonObject,
  entryIndex: number,
  projected: JsonObject,
  files: JsonObject,
  limits: { maxBytes?: number; maxEvents?: number },
): void {
  const source = object(projected.source ?? {});
  const original = typeof source.path === 'string' ? source.path : null;
  const value =
    typeof projected.path === 'string' ? files[projected.path] : null;
  const text = typeof value === 'string' ? value : null;
  const isAudit = original === 'runtime-events.jsonl';
  const integrity =
    typeof entry.integrity === 'string' ? entry.integrity : 'unknown';
  const sourceTruncated =
    projected.truncated === true || integrity === 'partial';
  if (isAudit && text !== null) {
    addAudit(attempt.trace.audit, text);
    attempt.trace.audit.truncated ||= sourceTruncated;
  }
  if (!limits.maxBytes) return;
  if (
    entry.kind === 'trajectory' &&
    original !== null &&
    original !== 'trajectory.jsonl' &&
    original !== 'session.jsonl' &&
    !isAudit &&
    !original.startsWith('tool-outputs/')
  )
    return;
  const path =
    entry.kind === 'delivery'
      ? 'delivery/' + (original ?? 'record-' + (entryIndex + 1) + '.txt')
      : (original ??
        (entry.kind === 'final-text'
          ? 'final-text.txt'
          : 'record-' + (entryIndex + 1) + '.txt'));
  const normalized =
    text === null ? '' : original?.endsWith('.jsonl') ? trajectory(text) : text;
  attempt.captured.set(path, {
    file: {
      sourceArtifactRef:
        typeof source.artifactRef === 'string'
          ? source.artifactRef
          : typeof entry.artifactRef === 'string'
            ? entry.artifactRef
            : null,
      sourcePointer: typeof source.pointer === 'string' ? source.pointer : null,
      sourceSizeBytes:
        typeof projected.sizeBytes === 'number' ? projected.sizeBytes : null,
      sourceIntegrity: integrity,
      sourceTruncated:
        isAudit && attempt.trace.audit.truncated ? true : sourceTruncated,
      redacted: projected.redacted === true,
      inspection:
        text !== null
          ? 'text'
          : projected.inspection === 'uninspected'
            ? 'uninspected'
            : 'unavailable',
      excerpted: false,
      toolResult: null,
      spans: [],
    },
    text: normalized,
    maxEvents: isAudit ? (limits.maxEvents ?? 0) : Infinity,
  });
}

/** Read the authorized execution view of each training Measurement. */
export async function trainingTraces(
  ctx: RuntimeContext,
  refs: string[],
  taskIds: string[],
  limits: { maxBytes?: number; maxEvents?: number } = {},
): Promise<TrainingTrace[]> {
  const result: TrainingTrace[] = [];
  for (const ref of refs) {
    ctx.signal.throwIfAborted();
    const full = object(
      await ctx.readEvidence([ref], { view: 'execution', format: 'files' }),
    );
    const files = object(full.files);
    if (!Array.isArray(full.measurements) || full.measurements.length !== 1)
      throw new Error('Expected one projected measurement');
    const measurement = object(full.measurements[0]);
    if (
      measurement.measurementRef !== ref ||
      !Array.isArray(measurement.entries)
    )
      throw new Error('Invalid measurement projection');
    const entries = measurement.entries.map((value) => object(value));
    for (const taskId of taskIds) {
      const attempts = new Map<string | null, Attempt>();
      function attempt(id: string | null): Attempt {
        let record = attempts.get(id);
        if (!record) {
          record = {
            trace: {
              taskId,
              measurementRef: ref,
              attemptId: id,
              files: {},
              audit: {
                taskId,
                measurementRef: ref,
                attemptId: id,
                available: false,
                truncated: false,
                malformed: 0,
                components: [],
              },
            },
            captured: new Map(),
          };
          attempts.set(id, record);
        }
        return record;
      }
      for (const [index, entry] of entries.entries()) {
        if (
          entry.itemId !== taskId ||
          !['trajectory', 'final-text', 'delivery'].includes(
            String(entry.kind),
          ) ||
          (!limits.maxBytes && entry.kind !== 'trajectory') ||
          !Array.isArray(entry.files)
        )
          continue;
        const current = attempt(
          typeof entry.attemptId === 'string' ? entry.attemptId : null,
        );
        const paths = entry.files.map((file) => object(file));
        if (!paths.length && entry.kind !== 'trajectory')
          capture(current, entry, index, {}, files, limits);
        for (const file of paths)
          capture(current, entry, index, file, files, limits);
      }
      if (!attempts.size) attempt(null);
      for (const { trace, captured } of attempts.values()) {
        // The canonical trajectory and session are duplicate event streams in
        // the standard evaluator. Use the session as a fallback when needed.
        const timeline = captured.get('trajectory.jsonl');
        const canonical = timeline?.text.trim() ? timeline : undefined;
        if (canonical) captured.delete('session.jsonl');
        if (limits.maxBytes) {
          linkToolAttachments(
            captured,
            canonical ?? captured.get('session.jsonl'),
          );
          boundFiles(captured, limits.maxBytes);
        }
        trace.files = Object.fromEntries(
          [...captured].map(([path, { file }]) => [path, file]),
        );
        result.push(trace);
      }
    }
  }
  return result;
}
