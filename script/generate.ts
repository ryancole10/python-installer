#!/usr/bin/env bun

import { $ } from "bun"

await $`bun ./packages/sdk/js/script/build.ts`
console.info("opencode generate: sdk build complete")

await $`bun dev generate > ../sdk/openapi.json`.cwd("packages/opencode")
console.info("opencode generate: openapi export complete")

await $`./script/format.ts`
console.info("opencode generate: format complete")
console.info("opencode generate complete")
