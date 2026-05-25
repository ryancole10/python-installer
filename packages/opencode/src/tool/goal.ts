import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { SessionGoal } from "../session/goal"
import { Config } from "../config/config"

const CreateGoalParams = Schema.Struct({
  objective: Schema.String.annotate({
    description: "The goal to achieve in this session",
  }),
  tokenBudget: Schema.optional(Schema.Finite).annotate({
    description: "Optional token budget for the goal (e.g. 100000)",
  }),
})

const UpdateGoalParams = Schema.Struct({
  status: Schema.Union([Schema.Literal("complete"), Schema.Literal("blocked")]).annotate({
    description: 'New status: "complete" (goal achieved), "blocked" (cannot proceed)',
  }),
})

function goalsEnabled(cfg: Config.Info) {
  return cfg.experimental?.goals === true
}

export const CreateGoalTool = Tool.define(
  "create_goal",
  Effect.gen(function* () {
    return {
      description: `Set a goal for the current session. The session will work autonomously to achieve the goal across multiple turns.

Only use this tool if:
- The goal was accidentally lost and needs to be reset
- The objective clearly changed
- The user explicitly asked you to set a new goal`,
      parameters: CreateGoalParams,
      execute: ((params: { readonly objective: string; readonly tokenBudget?: number }, ctx) =>
        Effect.gen(function* () {
          const configSvc = yield* Config.Service
          const cfg = yield* configSvc.get()
          if (!goalsEnabled(cfg)) {
            return { title: "Feature disabled", output: "Goals are not enabled. Set experimental.goals in your config.", metadata: {} }
          }
          yield* ctx.ask({
            permission: "create_goal",
            patterns: ["*"],
            always: ["*"],
            metadata: {},
          })
          const goalSvc = yield* SessionGoal.Service
          yield* goalSvc.set(ctx.sessionID, params.objective, params.tokenBudget)
          return {
            title: `Goal set: ${params.objective}`,
            output: `Goal has been set: ${params.objective}`,
            metadata: {},
          }
        })) as Tool.Def<typeof CreateGoalParams, {}>["execute"],
    }
  }),
)

export const UpdateGoalTool = Tool.define(
  "update_goal",
  Effect.gen(function* () {
    return {
      description: `Update the status of the current active goal.

Call with status "complete" only after verifying every requirement is satisfied.
Call with status "blocked" if the same blocking condition repeats for 3 consecutive turns.`,
      parameters: UpdateGoalParams,
      execute: ((params: { readonly status: "complete" | "blocked" }, ctx) =>
        Effect.gen(function* () {
          const configSvc = yield* Config.Service
          const cfg = yield* configSvc.get()
          if (!goalsEnabled(cfg)) {
            return { title: "Feature disabled", output: "Goals are not enabled. Set experimental.goals in your config.", metadata: {} }
          }
          yield* ctx.ask({
            permission: "update_goal",
            patterns: ["*"],
            always: ["*"],
            metadata: {},
          })
          const goalSvc = yield* SessionGoal.Service
          const goal = yield* goalSvc.updateStatus(ctx.sessionID, params.status)
          if (!goal) {
            return {
              title: "No active goal",
              output: "No active goal found for this session.",
              metadata: {},
            }
          }
          return {
            title: `Goal status: ${params.status}`,
            output: `Goal status updated to: ${params.status}`,
            metadata: {},
          }
        })) as Tool.Def<typeof UpdateGoalParams, {}>["execute"],
    }
  }),
)

export const GetGoalTool = Tool.define(
  "get_goal",
  Effect.gen(function* () {
    return {
      description: "Get the current goal for this session, or null if none is set.",
      parameters: Schema.Struct({}),
      execute: ((_params: {}, ctx) =>
        Effect.gen(function* () {
          const configSvc = yield* Config.Service
          const cfg = yield* configSvc.get()
          if (!goalsEnabled(cfg)) {
            return { title: "Feature disabled", output: "Goals are not enabled. Set experimental.goals in your config.", metadata: {} }
          }
          const goalSvc = yield* SessionGoal.Service
          const goal = yield* goalSvc.get(ctx.sessionID)
          if (!goal) {
            return { title: "No goal", output: "No active goal for this session.", metadata: {} }
          }
          const budgetInfo = goal.tokenBudget !== undefined
            ? `Tokens: ${goal.tokensUsed} / ${goal.tokenBudget}`
            : `Tokens: ${goal.tokensUsed}`
          return {
            title: `Goal: ${goal.objective}`,
            output: [
              `Objective: ${goal.objective}`,
              `Status: ${goal.status}`,
              budgetInfo,
              `Iterations: ${goal.iterationCount}`,
            ].join("\n"),
            metadata: {},
          }
        })) as Tool.Def<Schema.Struct<{}>, {}>["execute"],
    }
  }),
)
