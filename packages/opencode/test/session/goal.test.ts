import { NodeFileSystem } from "@effect/platform-node"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"
import { SessionGoal } from "../../src/session/goal"
import { Session } from "../../src/session/session"
import { Bus } from "../../src/bus"
import { Env } from "../../src/env"
import { LLM } from "../../src/session/llm"
import { Snapshot } from "../../src/snapshot"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { SyncEvent } from "@/sync"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionStatus } from "../../src/session/status"
import { SessionRunState } from "../../src/session/run-state"
import { BackgroundJob } from "@/background/job"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)

const deps = Layer.mergeAll(
  Session.defaultLayer,
  Snapshot.defaultLayer,
  LLM.defaultLayer,
  Env.defaultLayer,
  AppFileSystem.defaultLayer,
  BackgroundJob.defaultLayer,
  status,
  SyncEvent.defaultLayer,
  EventV2Bridge.defaultLayer,
).pipe(Layer.provideMerge(infra))

const layer = Layer.mergeAll(deps, SessionGoal.defaultLayer)
const it = testEffect(layer)

// ── SessionGoal.Service unit tests ──

it.instance("set creates goal in database", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    const goal = yield* goalSvc.set(chat.id, "write tests", 5000)
    expect(goal.objective).toBe("write tests")
    expect(goal.tokenBudget).toBe(5000)
    expect(goal.status).toBe("active")
    expect(goal.tokensUsed).toBe(0)
    expect(goal.timeUsedSeconds).toBe(0)
    expect(goal.goalID).toBeTruthy()
    expect(goal.iterationCount).toBe(0)
  }),
)

it.instance("accountUsage updates tokens and time", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "optimize queries")
    yield* goalSvc.accountUsage(chat.id, 150, 30)
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.tokensUsed).toBe(150)
    expect(goal!.timeUsedSeconds).toBe(30)
  }),
)

it.instance("budget_limited when token budget exceeded", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "costly task", 100)
    yield* goalSvc.accountUsage(chat.id, 101, 0)
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.status).toBe("budget_limited")
  }),
)

it.instance("pause and resume goal", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "important task")
    yield* goalSvc.pause(chat.id)
    let goal = yield* goalSvc.get(chat.id)
    expect(goal!.status).toBe("paused")
    yield* goalSvc.resume(chat.id)
    goal = yield* goalSvc.get(chat.id)
    expect(goal!.status).toBe("active")
  }),
)

it.instance("usageLimit sets usage_limited status", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "big task")
    yield* goalSvc.usageLimit(chat.id)
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.status).toBe("usage_limited")
  }),
)

it.instance("clear removes goal", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "temporary task")
    yield* goalSvc.clear(chat.id)
    const goal = yield* goalSvc.get(chat.id)
    expect(goal).toBeUndefined()
  }),
)

it.instance("isGoalContinueNeeded true for active", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    const goal = yield* goalSvc.set(chat.id, "active task")
    expect(goalSvc.isGoalContinueNeeded(goal)).toBe(true)
  }),
)

it.instance("isGoalContinueNeeded false for completed", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "done")
    yield* goalSvc.updateStatus(chat.id, "complete")
    const goal = yield* goalSvc.get(chat.id)
    expect(goalSvc.isGoalContinueNeeded(goal!)).toBe(false)
  }),
)

it.instance("isGoalContinueNeeded true for budget_limited", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "budget task", 100)
    yield* goalSvc.accountUsage(chat.id, 101, 0)
    const goal = yield* goalSvc.get(chat.id)
    expect(goalSvc.isGoalContinueNeeded(goal!)).toBe(true)
  }),
)

it.instance("incrementIteration increments count", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "iterative task")
    yield* goalSvc.incrementIteration(chat.id)
    yield* goalSvc.incrementIteration(chat.id)
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.iterationCount).toBe(2)
  }),
)

it.instance("incrementIteration has no cap", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "long task")
    for (let i = 0; i < 100; i++) {
      yield* goalSvc.incrementIteration(chat.id)
    }
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.iterationCount).toBe(100)
    expect(goal!.status).toBe("active")
  }),
)

it.instance("accountUsage does not budget-limit paused goal", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "paused budget task", 100)
    yield* goalSvc.pause(chat.id)
    yield* goalSvc.accountUsage(chat.id, 200, 0)
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.status).toBe("paused")
  }),
)

it.instance("updateStatus changes goal status", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "status test")
    yield* goalSvc.updateStatus(chat.id, "blocked")
    const goal = yield* goalSvc.get(chat.id)
    expect(goal!.status).toBe("blocked")
  }),
)

it.instance("getContinuationPrompt includes objective and time", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "my objective")
    yield* goalSvc.accountUsage(chat.id, 500, 120)
    const goal = yield* goalSvc.get(chat.id)
    const prompt = goalSvc.getContinuationPrompt(goal!)
    expect(prompt).toContain("my objective")
    expect(prompt).toContain("500")
    expect(prompt).toContain("2m")
  }),
)

it.instance("getBudgetLimitPrompt includes wrap-up", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    yield* goalSvc.set(chat.id, "expensive task", 1000)
    yield* goalSvc.accountUsage(chat.id, 999, 60)
    const goal = yield* goalSvc.get(chat.id)
    const prompt = goalSvc.getBudgetLimitPrompt(goal!)
    expect(prompt).toContain("expensive task")
    expect(prompt).toContain("Wrap up")
    expect(prompt).toContain("999")
  }),
)

it.instance("get returns undefined for non-existent goal", () =>
  Effect.gen(function* () {
    const goalSvc = yield* SessionGoal.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Goal test" })
    const goal = yield* goalSvc.get(chat.id)
    expect(goal).toBeUndefined()
  }),
)

// ── --token-budget parsing regex tests ──

const BUDGET_RE = /--token-budget\s+(\d+)/

it.instance("--token-budget parses valid value", () =>
  Effect.gen(function* () {
    const input = "--token-budget 5000 fix the bug"
    const match = input.match(BUDGET_RE)
    expect(match).toBeTruthy()
    expect(Number(match![1])).toBe(5000)
    const stripped = input.replace(/--token-budget\s+\d+/, "").trim()
    expect(stripped).toBe("fix the bug")
  }),
)

it.instance("--token-budget handles large value", () =>
  Effect.gen(function* () {
    const match = "--token-budget 1000000 do it".match(BUDGET_RE)
    expect(Number(match![1])).toBe(1000000)
  }),
)

it.instance("--token-budget absent returns null", () =>
  Effect.gen(function* () {
    expect("fix the bug".match(BUDGET_RE)).toBeNull()
  }),
)
