import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { ProviderPlugins } from "@opencode-ai/core/plugin/provider"
import { OrcaRouterPlugin } from "@opencode-ai/core/plugin/provider/orcarouter"
import { expectPluginRegistered, it, provider } from "./provider-helper"

describe("OrcaRouterPlugin", () => {
  it.effect("is registered so legacy referer headers can be applied", () =>
    Effect.sync(() =>
      expectPluginRegistered(
        ProviderPlugins.map((item) => item.id),
        "orcarouter",
      ),
    ),
  )

  it.effect("applies legacy referer headers only to orcarouter", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(OrcaRouterPlugin)
      const result = yield* plugin.trigger(
        "provider.update",
        {},
        {
          provider: provider("orcarouter", {
            options: { headers: { Existing: "value" }, body: {}, aisdk: { provider: {}, request: {} } },
          }),
          cancel: false,
        },
      )
      const ignored = yield* plugin.trigger("provider.update", {}, { provider: provider("openrouter"), cancel: false })
      expect(result.provider.options.headers).toEqual({
        Existing: "value",
        "HTTP-Referer": "https://opencode.ai/",
        "X-Title": "opencode",
      })
      expect(ignored.provider.options.headers).toEqual({})
    }),
  )

  it.effect("uses the exact OrcaRouter header casing and set", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(OrcaRouterPlugin)
      const result = yield* plugin.trigger("provider.update", {}, { provider: provider("orcarouter"), cancel: false })

      expect(result.provider.options.headers).toEqual({
        "HTTP-Referer": "https://opencode.ai/",
        "X-Title": "opencode",
      })
      expect(result.provider.options.headers).not.toHaveProperty("http-referer")
      expect(result.provider.options.headers).not.toHaveProperty("x-title")
      expect(result.provider.options.headers).not.toHaveProperty("X-Source")
    }),
  )

  it.effect("lets configured OrcaRouter headers override defaults", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(OrcaRouterPlugin)
      const result = yield* plugin.trigger(
        "provider.update",
        {},
        {
          provider: provider("orcarouter", {
            options: {
              headers: { "HTTP-Referer": "https://example.com/", "X-Title": "custom-title" },
              body: {},
              aisdk: { provider: {}, request: {} },
            },
          }),
          cancel: false,
        },
      )

      expect(result.provider.options.headers).toEqual({
        "HTTP-Referer": "https://example.com/",
        "X-Title": "custom-title",
      })
    }),
  )

  it.effect("guards headers to the exact orcarouter provider id", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(OrcaRouterPlugin)
      const ignored = yield* plugin.trigger(
        "provider.update",
        {},
        {
          provider: provider("custom-orcarouter", {
            endpoint: { type: "aisdk", package: "orcarouter" },
          }),
          cancel: false,
        },
      )

      expect(ignored.provider.options.headers).toEqual({})
    }),
  )
})
