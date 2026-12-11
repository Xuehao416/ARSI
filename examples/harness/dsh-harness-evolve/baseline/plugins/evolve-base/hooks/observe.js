export const id = 'observe-tools';
export const events = ['tools/pre-execute'];
export function handle() {
  return { decision: 'allow' };
}
