import {
  OperationRejectedError,
  type RuntimeContext,
  type JsonObject,
} from '../../contracts/index.js';
import { parseConfig, SchemaValidationError } from '../../shared/schema.js';
import { prepareAgentProject } from '../shared/agent-editing/project.js';
export async function report<T extends JsonObject, R>(
  ctx: RuntimeContext,
  agent: string,
  prompt: string,
  files: JsonObject,
  message: string,
  schema: JsonObject,
  project: (data: T) => R,
): Promise<R> {
  const cwd = await prepareAgentProject(ctx, prompt, files, [], []);
  function submission(data: JsonObject): R {
    try {
      const value = parseConfig<T>(schema, data, 'report');
      return project(value);
    } catch (error) {
      if (error instanceof SchemaValidationError)
        throw new OperationRejectedError(error.message, { cause: error });
      throw error;
    }
  }
  const result = await ctx.invokeAgent(
    agent,
    {
      message,
      cwd,
      tools: [
        {
          name: 'report',
          description: 'Submit the completed analysis.',
          inputSchema: schema,
        },
      ],
    },
    {
      validateTool(name, input, accepted) {
        if (name !== 'report' || accepted.length)
          throw new OperationRejectedError('Deliver exactly one report');
        submission(input);
      },
      missingDelivery(accepted) {
        if (accepted.length !== 1)
          return 'Submit exactly one report using the report tool.';
      },
    },
  );
  if (result.toolCalls?.length !== 1 || result.toolCalls[0]?.name !== 'report')
    throw new OperationRejectedError('Missing accepted report');
  return submission(result.toolCalls[0].input);
}
