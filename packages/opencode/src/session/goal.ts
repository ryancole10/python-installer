import { Effect, Layer, Context } from "effect"
import { Database } from "@/storage/db"
import { eq } from "drizzle-orm"
import { GoalTable, type GoalStatus } from "./session.sql"
import type { SessionID } from "./schema"

const DEFAULT_MAX_ITERATIONS = 50

export type GoalState = {
  threadID: SessionID
  objective: string
  status: GoalStatus
  tokenBudget?: number
  tokensUsed: number
  iterationCount: number
  timeCreated: number
  timeUpdated: number
}

export interface Interface {
  readonly get: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
  readonly set: (threadID: SessionID, objective: string, tokenBudget?: number) => Effect.Effect<GoalState>
  readonly updateStatus: (threadID: SessionID, status: GoalStatus) => Effect.Effect<GoalState | undefined>
  readonly accountUsage: (threadID: SessionID, tokensDelta: number) => Effect.Effect<GoalState | undefined>
  readonly incrementIteration: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
  readonly clear: (threadID: SessionID) => Effect.Effect<void>
  readonly isGoalContinueNeeded: (state: GoalState) => boolean
  readonly getContinuationPrompt: (state: GoalState) => string
  readonly getBudgetLimitPrompt: (state: GoalState) => string
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionGoal") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const get: Interface["get"] = Effect.fn("Goal.get")(function* (threadID: SessionID) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) => db.select().from(GoalTable).where(eq(GoalTable.thread_id, threadID)).limit(1).all()),
      )
      const row = rows[0]
      if (!row) return undefined
      return rowToState(row)
    })

    const set: Interface["set"] = Effect.fn("Goal.set")(function* (threadID: SessionID, objective: string, tokenBudget?: number) {
      const now = Date.now()
      yield* Effect.sync(() =>
        Database.transaction((db) => {
          db.insert(GoalTable)
            .values({
              thread_id: threadID,
              objective,
              status: "active",
              token_budget: tokenBudget ?? null,
              tokens_used: 0,
              iteration_count: 0,
              time_created: now,
              time_updated: now,
            })
            .onConflictDoUpdate({
              target: GoalTable.thread_id,
              set: {
                objective,
                status: "active",
                token_budget: tokenBudget ?? null,
                tokens_used: 0,
                iteration_count: 0,
                time_updated: now,
              },
            })
            .run()
        }),
      )
      return {
        threadID,
        objective,
        status: "active" as GoalStatus,
        tokenBudget,
        tokensUsed: 0,
        iterationCount: 0,
        timeCreated: now,
        timeUpdated: now,
      }
    })

    const updateStatus: Interface["updateStatus"] = Effect.fn("Goal.updateStatus")(function* (threadID: SessionID, status: GoalStatus) {
      const now = Date.now()
      yield* Effect.sync(() =>
        Database.use((db) =>
          db.update(GoalTable).set({ status, time_updated: now }).where(eq(GoalTable.thread_id, threadID)).run(),
        ),
      )
      return yield* get(threadID)
    })

    const accountUsage: Interface["accountUsage"] = Effect.fn("Goal.accountUsage")(function* (threadID: SessionID, tokensDelta: number) {
      const goal = yield* get(threadID)
      if (!goal) return undefined
      const newTokens = goal.tokensUsed + tokensDelta
      const now = Date.now()
      const shouldBudgetLimit = goal.tokenBudget !== undefined && newTokens >= goal.tokenBudget
      const newStatus: GoalStatus = shouldBudgetLimit ? "budget_limited" : goal.status
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ tokens_used: newTokens, status: newStatus, time_updated: now })
            .where(eq(GoalTable.thread_id, threadID))
            .run(),
        ),
      )
      return { ...goal, tokensUsed: newTokens, status: newStatus, timeUpdated: now }
    })

    const incrementIteration: Interface["incrementIteration"] = Effect.fn("Goal.incrementIteration")(function* (threadID: SessionID) {
      const goal = yield* get(threadID)
      if (!goal) return undefined
      const newCount = goal.iterationCount + 1
      const now = Date.now()
      const shouldLimitReached = newCount >= DEFAULT_MAX_ITERATIONS
      const newStatus: GoalStatus = shouldLimitReached ? "iteration_limit_reached" : goal.status
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ iteration_count: newCount, status: newStatus, time_updated: now })
            .where(eq(GoalTable.thread_id, threadID))
            .run(),
        ),
      )
      return { ...goal, iterationCount: newCount, status: newStatus, timeUpdated: now }
    })

    const clear: Interface["clear"] = Effect.fn("Goal.clear")(function* (threadID: SessionID) {
      yield* Effect.sync(() =>
        Database.use((db) => db.delete(GoalTable).where(eq(GoalTable.thread_id, threadID)).run()),
      )
    })

    const isGoalContinueNeeded: Interface["isGoalContinueNeeded"] = (state: GoalState) => {
      return state.status === "active" || state.status === "budget_limited"
    }

    const getContinuationPrompt: Interface["getContinuationPrompt"] = (state: GoalState) => {
      return [
        `Continue working toward the active goal.`,
        ``,
        `<objective>${state.objective}</objective>`,
        ``,
        `Iteration: ${state.iterationCount + 1}`,
        state.tokenBudget !== undefined
          ? `Tokens used: ${state.tokensUsed} / ${state.tokenBudget}`
          : `Tokens used: ${state.tokensUsed}`,
        ``,
        `Before deciding that the goal is achieved, verify it:`,
        `- Derive concrete requirements from the objective`,
        `- Preserve the original scope; do not redefine success`,
        `- For every explicit requirement, identify authoritative evidence`,
        `- Inspect relevant current-state sources: files, command output, test results`,
        `- Only mark achieved when current evidence proves every requirement satisfied`,
        `- If achieved, call update_goal with status "complete"`,
        ``,
        `If the same blocking condition repeats for 3 consecutive goal turns, call update_goal with status "blocked".`,
      ].join("\n")
    }

    const getBudgetLimitPrompt: Interface["getBudgetLimitPrompt"] = (state: GoalState) => {
      return [
        `The active goal has reached its token budget.`,
        ``,
        `<objective>${state.objective}</objective>`,
        ``,
        `Tokens used: ${state.tokensUsed}${state.tokenBudget !== undefined ? ` / ${state.tokenBudget}` : ""}`,
        `Iterations completed: ${state.iterationCount}`,
        ``,
        `Do not start new substantive work. Wrap up this turn:`,
        `- Summarize useful progress`,
        `- Identify remaining work or blockers`,
        `- Leave the user with a clear next step`,
        `- Do NOT call update_goal unless the goal is actually complete`,
      ].join("\n")
    }

    return Service.of({
      get,
      set,
      updateStatus,
      accountUsage,
      incrementIteration,
      clear,
      isGoalContinueNeeded,
      getContinuationPrompt,
      getBudgetLimitPrompt,
    })
  }),
)

function rowToState(row: typeof GoalTable.$inferSelect): GoalState {
  return {
    threadID: row.thread_id,
    objective: row.objective,
    status: row.status as GoalStatus,
    tokenBudget: row.token_budget ?? undefined,
    tokensUsed: row.tokens_used,
    iterationCount: row.iteration_count,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

export const defaultLayer = layer

export * as SessionGoal from "./goal"