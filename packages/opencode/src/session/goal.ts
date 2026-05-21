import { Effect, Layer, Context } from "effect"
import { Database } from "@/storage/db"
import { eq } from "drizzle-orm"
import { GoalTable, type GoalStatus } from "./session.sql"
import type { SessionID } from "./schema"
import crypto from "crypto"

export type GoalState = {
  threadID: SessionID
  goalID: string
  objective: string
  status: GoalStatus
  tokenBudget?: number
  tokensUsed: number
  timeUsedSeconds: number
  iterationCount: number
  timeCreated: number
  timeUpdated: number
}

export interface Interface {
  readonly get: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
  readonly set: (threadID: SessionID, objective: string, tokenBudget?: number) => Effect.Effect<GoalState>
  readonly updateStatus: (threadID: SessionID, status: GoalStatus) => Effect.Effect<GoalState | undefined>
  readonly accountUsage: (threadID: SessionID, tokensDelta: number, timeDeltaSeconds: number) => Effect.Effect<GoalState | undefined>
  readonly incrementIteration: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
  readonly pause: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
  readonly resume: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
  readonly usageLimit: (threadID: SessionID) => Effect.Effect<GoalState | undefined>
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
      const goalID = crypto.randomUUID()
      yield* Effect.sync(() =>
        Database.transaction((db) => {
          db.insert(GoalTable)
            .values({
              thread_id: threadID,
              goal_id: goalID,
              objective,
              status: "active",
              token_budget: tokenBudget ?? null,
              tokens_used: 0,
              time_used_seconds: 0,
              iteration_count: 0,
              time_created: now,
              time_updated: now,
            })
            .onConflictDoUpdate({
              target: GoalTable.thread_id,
              set: {
                goal_id: goalID,
                objective,
                status: "active",
                token_budget: tokenBudget ?? null,
                tokens_used: 0,
                time_used_seconds: 0,
                iteration_count: 0,
                time_updated: now,
              },
            })
            .run()
        }),
      )
      return {
        threadID,
        goalID,
        objective,
        status: "active" as GoalStatus,
        tokenBudget,
        tokensUsed: 0,
        timeUsedSeconds: 0,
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

    const accountUsage: Interface["accountUsage"] = Effect.fn("Goal.accountUsage")(function* (
      threadID: SessionID, tokensDelta: number, timeDeltaSeconds: number,
    ) {
      const goal = yield* get(threadID)
      if (!goal) return undefined
      const newTokens = goal.tokensUsed + tokensDelta
      const newTime = goal.timeUsedSeconds + timeDeltaSeconds
      const now = Date.now()
      const shouldBudgetLimit = goal.tokenBudget !== undefined && newTokens >= goal.tokenBudget
      const budgetLimited = goal.status === "active" && shouldBudgetLimit
      const newStatus: GoalStatus = budgetLimited ? "budget_limited" : goal.status
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ tokens_used: newTokens, time_used_seconds: newTime, status: newStatus, time_updated: now })
            .where(eq(GoalTable.thread_id, threadID))
            .run(),
        ),
      )
      return { ...goal, tokensUsed: newTokens, timeUsedSeconds: newTime, status: newStatus, timeUpdated: now }
    })

    const pause: Interface["pause"] = Effect.fn("Goal.pause")(function* (threadID: SessionID) {
      return yield* updateStatus(threadID, "paused")
    })

    const incrementIteration: Interface["incrementIteration"] = Effect.fn("Goal.incrementIteration")(function* (threadID: SessionID) {
      const goal = yield* get(threadID)
      if (!goal) return undefined
      const now = Date.now()
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ iteration_count: goal.iterationCount + 1, time_updated: now })
            .where(eq(GoalTable.thread_id, threadID))
            .run(),
        ),
      )
      return { ...goal, iterationCount: goal.iterationCount + 1, timeUpdated: now }
    })

    const resume: Interface["resume"] = Effect.fn("Goal.resume")(function* (threadID: SessionID) {
      return yield* updateStatus(threadID, "active")
    })

    const usageLimit: Interface["usageLimit"] = Effect.fn("Goal.usageLimit")(function* (threadID: SessionID) {
      return yield* updateStatus(threadID, "usage_limited")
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
        `Continue working toward your goal:`,
        ``,
        `<objective>${state.objective}</objective>`,
        ``,
        `Iteration: ${state.iterationCount + 1}`,
        state.tokenBudget !== undefined
          ? `Tokens used: ${state.tokensUsed} / ${state.tokenBudget}`
          : `Tokens used: ${state.tokensUsed}`,
        `Time used: ${fmtDuration(state.timeUsedSeconds)}`,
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
        `Time used: ${fmtDuration(state.timeUsedSeconds)}`,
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
      pause,
      resume,
      usageLimit,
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
    goalID: row.goal_id,
    objective: row.objective,
    status: row.status as GoalStatus,
    tokenBudget: row.token_budget ?? undefined,
    tokensUsed: row.tokens_used,
    timeUsedSeconds: row.time_used_seconds,
    iterationCount: row.iteration_count,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

function fmtDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return `${h}h ${m}m`
}

export const defaultLayer = layer

export * as SessionGoal from "./goal"
