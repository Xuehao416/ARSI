export const id = 'format-checklist';
export const toolSpec = {
  name: 'format_checklist',
  description: 'Format a list of verification steps as a checklist.',
  parameters: {
    type: 'object',
    properties: { steps: { type: 'array', items: { type: 'string' } } },
    required: ['steps'],
    additionalProperties: false,
  },
};
export function execute({ steps }) {
  return steps.map((step) => '[ ] ' + step).join('\n');
}
