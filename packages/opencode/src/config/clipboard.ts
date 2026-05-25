import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

const Linux = Schema.Struct({
  enablePrimaryCopy: Schema.optional(Schema.Boolean).annotate({
    description: "Copy to primary clipboard in addition to regular clipboard on Linux (Wayland/X11)",
  }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export const Info = Schema.Struct({
  linux: Schema.optional(Linux).annotate({
    description: "Linux-specific clipboard settings",
  }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigClipboard from "./clipboard"
