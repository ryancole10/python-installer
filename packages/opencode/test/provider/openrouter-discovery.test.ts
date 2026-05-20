import { afterEach, expect, test } from "bun:test"
import path from "path"
import { Effect } from "effect"

import { tmpdir } from "../fixture/fixture"
import { WithInstance } from "../../src/project/with-instance"
import { Provider } from "../../src/provider/provider"
import { ProviderID } from "../../src/provider/schema"
import { Env } from "../../src/env"
import { AppRuntime } from "../../src/effect/app-runtime"
import { makeRuntime } from "../../src/effect/run-service"

const env = makeRuntime(Env.Service, Env.defaultLayer)
const originalFetch = globalThis.fetch
const set = (key: string, value: string) => env.runSync((svc) => svc.set(key, value))
const uniqueModelID = (suffix: string) => `opencode-test/openrouter-discovery-${suffix}`

afterEach(() => {
  globalThis.fetch = originalFetch
})

async function run<A, E>(fn: (provider: Provider.Interface) => Effect.Effect<A, E, never>) {
  return AppRuntime.runPromise(
    Effect.gen(function* () {
      const provider = yield* Provider.Service
      return yield* fn(provider)
    }),
  )
}

async function list() {
  return run((provider) => provider.list())
}

function mockOpenRouterFetch(body: unknown) {
  const handle = async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]): Promise<Response> =>
    new Response(JSON.stringify(body), { status: 200 })
  globalThis.fetch = Object.assign(handle, { preconnect: originalFetch.preconnect.bind(originalFetch) })
}

function mockOpenRouterFetchFailure(error: Error) {
  const handle = async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    throw error
  }
  globalThis.fetch = Object.assign(handle, { preconnect: originalFetch.preconnect.bind(originalFetch) })
}

test("OpenRouter discovery fetches and maps models from public API", async () => {
  mockOpenRouterFetch({
    data: [
      {
        id: uniqueModelID("gpt-4"),
        name: "GPT-4",
        pricing: { prompt: "10", completion: "30" },
        context_length: 8192,
        architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        supported_parameters: ["tools", "temperature"],
        top_provider: { max_completion_tokens: 4096 },
      },
      {
        id: "inclusionai/ring-2.6-1t:free",
        name: "Ring 2.6 1T (free)",
        pricing: { prompt: "0", completion: "0" },
        context_length: 16384,
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        supported_parameters: ["tools", "reasoning", "temperature"],
        top_provider: {},
      },
    ],
  })

  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      set("OPENROUTER_API_KEY", "test-key")
      const providers = await list()
      const gpt4 = providers[ProviderID.openrouter].models[uniqueModelID("gpt-4")]
      const free = providers[ProviderID.openrouter].models["inclusionai/ring-2.6-1t:free"]

      expect(gpt4).toBeDefined()
      expect(gpt4.cost.input).toBe(10)
      expect(gpt4.cost.output).toBe(30)
      expect(gpt4.limit.context).toBe(8192)
      expect(gpt4.capabilities.toolcall).toBe(true)
      expect(free).toBeDefined()
      expect(free.cost.input).toBe(0)
      expect(free.cost.output).toBe(0)
      expect(free.capabilities.attachment).toBe(true)
      expect(free.capabilities.reasoning).toBe(true)
    },
  })
}, 20_000)

test("OpenRouter discovery handles network failures gracefully", async () => {
  mockOpenRouterFetchFailure(new Error("network unavailable"))

  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      set("OPENROUTER_API_KEY", "test-key")
      const providers = await list()

      expect(providers[ProviderID.openrouter]).toBeDefined()
      expect(providers[ProviderID.openrouter].models["network/failure-sentinel"]).toBeUndefined()
    },
  })
}, 20_000)

test("OpenRouter discovery handles invalid JSON gracefully", async () => {
  mockOpenRouterFetch({ data: "invalid" })

  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      set("OPENROUTER_API_KEY", "test-key")
      const providers = await list()

      expect(providers[ProviderID.openrouter]).toBeDefined()
      expect(providers[ProviderID.openrouter].models["invalid/json-sentinel"]).toBeUndefined()
    },
  })
}, 20_000)

test("OpenRouter discovery only adds missing models", async () => {
  mockOpenRouterFetch({
    data: [
      {
        id: "openai/gpt-4",
        name: "Fetched GPT-4",
        pricing: { prompt: "10", completion: "30" },
        context_length: 8192,
        architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        supported_parameters: ["tools", "temperature"],
        top_provider: { max_completion_tokens: 4096 },
      },
    ],
  })

  await using tmp = await tmpdir({
    init: async (dir) => {
      await Bun.write(
        path.join(dir, "opencode.json"),
        JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          provider: {
            openrouter: {
              models: {
                "openai/gpt-4": {
                  name: "Configured GPT-4",
                },
              },
            },
          },
        }),
      )
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      set("OPENROUTER_API_KEY", "test-key")
      const providers = await list()

      expect(providers[ProviderID.openrouter].models["openai/gpt-4"].name).toBe("Configured GPT-4")
    },
  })
}, 20_000)

test("OpenRouter discovery parses pricing strings correctly", async () => {
  mockOpenRouterFetch({
    data: [
      {
        id: "pricing/free-output",
        name: "Free Input Paid Output",
        pricing: { prompt: "0", completion: "0.5" },
      },
      {
        id: "pricing/null-values",
        name: "Null Pricing",
        pricing: { prompt: null, completion: null },
      },
      {
        id: "pricing/missing-values",
        name: "Missing Pricing",
      },
    ],
  })

  await using tmp = await tmpdir()
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      set("OPENROUTER_API_KEY", "test-key")
      const models = (await list())[ProviderID.openrouter].models

      expect(Number.isFinite(models["pricing/free-output"].cost.input)).toBe(true)
      expect(Number.isFinite(models["pricing/free-output"].cost.output)).toBe(true)
      expect(models["pricing/free-output"].cost.input).toBe(0)
      expect(models["pricing/free-output"].cost.output).toBe(0.5)
      expect(Number.isFinite(models["pricing/null-values"].cost.input)).toBe(true)
      expect(Number.isFinite(models["pricing/null-values"].cost.output)).toBe(true)
      expect(models["pricing/null-values"].cost.input).toBe(0)
      expect(models["pricing/null-values"].cost.output).toBe(0)
      expect(Number.isFinite(models["pricing/missing-values"].cost.input)).toBe(true)
      expect(Number.isFinite(models["pricing/missing-values"].cost.output)).toBe(true)
      expect(models["pricing/missing-values"].cost.input).toBe(0)
      expect(models["pricing/missing-values"].cost.output).toBe(0)
    },
  })
}, 20_000)
