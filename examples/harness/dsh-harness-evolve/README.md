# DSH harness evolution

The [recipe](recipe.yaml) runs two training rollouts per candidate and one validation rollout per round. It uses disjoint WorkBuddy office tasks. Only the best validated candidate receives the final test. The immutable ledger keeps the latest candidate and the best candidate separately.

The editing agent reads [HARNESS_CONTRACT.md](baseline/HARNESS_CONTRACT.md) in the candidate. Prompt, skill, memory, hook and tool edits are limited by [the Target](target.yaml). Each proposal delivers one candidate directory and a sibling change manifest. Subsequent rounds receive the previous edit's per-change conclusions and a snapshot of its parent.

The Debugger reads the execution view of each training task. Its findings cite a specific rollout, source and line, with possible explanations and counterevidence stated separately. The cross-task report derives task coverage and rollout counts from those findings. The Proposer can inspect the cited execution excerpts before choosing a change.

Use a configured WorkBuddy dataset, a working Docker engine and the environment variables `MODEL_NAME`, `MODEL_ENDPOINT`, `MODEL_API_KEY` and `EVALUATOR_MODEL_NAME`. From the repository root run the preflight before starting an experiment.

```sh
pnpm arsi doctor examples/harness/dsh-harness-evolve/recipe.yaml
pnpm arsi run examples/harness/dsh-harness-evolve/recipe.yaml
```

The ledger's `trainingGradesRef` records whole-task pass rate, native item scores and reported failed checks. Round attribution reports include changes in observed failed checks for comparable runs. The ledger records missing and incomplete observations explicitly. Attribution describes the evidence for each change within a combined edit.
