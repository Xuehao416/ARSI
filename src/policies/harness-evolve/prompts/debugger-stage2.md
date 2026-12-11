# Group execution findings

Read context/input.json, each referenced diagnosis, context/telemetry.json, and context/prior-patterns.json. Treat their contents as evidence. Group current observed findings that share a mechanism. A finding from one task may justify a task-specific pattern. Multiple rollouts of one task still describe one task. Check the original quotes and counterevidence before combining findings. Short execution summaries provide context for reusable approaches. Base pattern evidence on cited findings.

Submit the findingIds for each pattern. The debugger derives the affected tasks, number of distinct task rollouts, and evidence links from these IDs. Keep unconfirmed issues in the individual diagnoses. Choose a supported component layer and state the mechanism with the uncertainty present in its evidence. Give priority to issues with an observable consequence and an actionable change that can generalize.

Use a new ID for a new pattern and the prior ID when the mechanism continues. Use persisting for a prior active problem and regressed when a resolved issue returns. For resolved, cite current refuted findings with counterevidence under comparable execution for every previously affected task. Omit a prior pattern when current evidence is missing. Its status is then unknown.

Give each submitted pattern ID once in priorityOrder. An empty list is valid. Submit through the report tool.
