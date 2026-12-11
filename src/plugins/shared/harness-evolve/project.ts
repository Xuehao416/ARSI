import { canonical } from '../../../shared/json.js';
export function evidencePath(index: number) {
  return (
    'context/evidence/task-' + String(index + 1).padStart(4, '0') + '.json'
  );
}
export const projectJson = (value: unknown): string =>
  JSON.stringify(JSON.parse(canonical(value)), null, 2);
