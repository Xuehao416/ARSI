import type { OperationDoctor } from '../../contracts/index.js';
import { object, strings } from '../../shared/json.js';

export function disjointSplits(...splits: string[][]): boolean {
  const ids = splits.flat();
  return new Set(ids).size === ids.length;
}

export const checkLedger: OperationDoctor = (context) => {
  const dataset = context.recipe.policyConfig.dataset;
  if (
    !dataset ||
    typeof dataset !== 'object' ||
    Array.isArray(dataset) ||
    !Array.isArray(dataset.trainTaskIds)
  )
    return [
      {
        id: 'dataset-splits',
        reason: 'The Policy provides the ledger dataset at execution time.',
      },
    ];
  const split = object(dataset);
  return [
    {
      id: 'dataset-splits',
      reason:
        'Use unique task IDs and keep training, validation and test sets disjoint.',
      check() {
        const train = strings(split.trainTaskIds);
        return (
          train.length > 0 &&
          disjointSplits(
            train,
            strings(split.validationTaskIds ?? []),
            strings(split.testTaskIds ?? []),
          )
        );
      },
    },
  ];
};
