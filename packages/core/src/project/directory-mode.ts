export * as DirectoryMode from "./directory-mode.js"

import path, { type PlatformPath } from "path"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { applyEdits, modify, parse } from "jsonc-parser"
import { Project } from "@opencode/schema/project"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import type { Resolved } from "../project.js"
import type { AbsolutePath } from "../schema.js"

// In directory mode the opened directory is the Project. The repository it sits in is only its VCS root
// (`Resolved.directory`), which snapshots, diffs and instruction discovery keep using.

export type Mode = Project.Mode
export type Info = Project.ModeInfo

/** Marks a directory-mode Project ID, so it never collides with an ID derived from a repository. */
export const prefix = "dir_"

export function owns(projectID: string) {
  return projectID.startsWith(prefix)
}

/** The six characters that name a Project's folders, taken after the prefix so directory-mode Projects stay apart. */
export function short(projectID: string) {
  return owns(projectID) ? projectID.slice(0, prefix.length + 6) : projectID.slice(0, 6)
}

/** One spelling per directory: separators and trailing ones normalized, and letter case folded on Windows. */
export function key(directory: string, rules: PlatformPath = path) {
  const normalized = rules.normalize(directory)
  const trimmed =
    normalized.length > rules.parse(normalized).root.length ? normalized.replace(/[\\/]+$/, "") : normalized
  return rules.sep === "\\" ? trimmed.toLowerCase() : trimmed
}

export function id(directory: string, rules: PlatformPath = path) {
  return Project.ID.make(prefix + Hash.fast(key(directory, rules)))
}

/** The directory's own Project, standing on whatever VCS root was discovered for it. */
export function scope(found: Resolved, directory: AbsolutePath): Resolved {
  return { id: id(directory), directory: found.directory, canonical: directory, vcs: found.vcs }
}

/** `OPENCODE_PROJECT_MODE`, which wins over the config file. */
export const Override = Context.Reference<string | undefined>("@opencode/DirectoryMode/Override", {
  defaultValue: () => process.env.OPENCODE_PROJECT_MODE,
})

// FORK: `OPENCODE_PROJECT_MODE_DEFAULT`, the mode while neither the environment nor the config sets one. Unlike
// `OPENCODE_PROJECT_MODE` it leaves the setting changeable.
export const Fallback = Context.Reference<string | undefined>("@opencode/DirectoryMode/Fallback", {
  defaultValue: () => process.env.OPENCODE_PROJECT_MODE_DEFAULT,
})

export interface Interface {
  readonly current: Effect.Effect<Project.ModeInfo>
  /** Writes `experimental.project_mode` to the global config. Has no effect on `current` while the environment sets a mode. */
  readonly set: (mode: Project.Mode) => Effect.Effect<void, FSUtil.Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/DirectoryMode") {}

// Kept in step with ConfigDiscovery.names, which this module cannot import: config discovery depends on the Project.
const names = ["opencode.json", "opencode.jsonc"]
const decode = Schema.decodeUnknownOption(Project.Mode)
const decodeDocument = Schema.decodeUnknownOption(
  Schema.Struct({ experimental: Schema.optional(Schema.Struct({ project_mode: Schema.optional(Project.Mode) })) }),
)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const override = decode(yield* Override)
    const fallback = Option.getOrElse(decode(yield* Fallback), () => "git" as const)
    const files = names.map((name) => path.join(global.config, name))

    // The mode decides which Project a directory is, so a project's own config cannot set it: only the global
    // config counts, and its later file wins as it does for every other setting.
    const read = Effect.gen(function* () {
      const texts = yield* Effect.forEach(files, (file) =>
        fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined)),
      )
      return texts
        .flatMap((text) => (text === undefined ? [] : Option.toArray(decodeDocument(parse(text)))))
        .flatMap((document) => document.experimental?.project_mode ?? [])
        .at(-1)
    })
    const [configured, invalidate] = yield* Effect.cachedInvalidateWithTTL(read, "1 second")

    return Service.of({
      current: Effect.gen(function* () {
        if (Option.isSome(override)) return { mode: override.value, source: "env" as const }
        const mode = yield* configured
        return mode ? { mode, source: "config" as const } : { mode: fallback, source: "default" as const }
      }),
      set: Effect.fn("DirectoryMode.set")(function* (mode) {
        const file = (yield* Effect.filter(files, fs.isFile)).at(-1) ?? files[1]
        const text = (yield* fs.readFileStringSafe(file)) ?? "{}\n"
        const updated = yield* Effect.try({
          try: () =>
            applyEdits(
              text,
              modify(text, ["experimental", "project_mode"], mode, {
                formattingOptions: { tabSize: 2, insertSpaces: true },
              }),
            ),
          catch: (cause) => new FSUtil.FileSystemError({ method: "project.mode", cause }),
        })
        yield* fs.writeWithDirs(file, updated.endsWith("\n") ? updated : `${updated}\n`)
        yield* invalidate
      }),
    })
  }),
)

export function configured(options?: { readonly mode?: Project.Mode; readonly fallback?: Project.Mode }) {
  const base = options?.fallback ? layer.pipe(Layer.provide(Layer.succeed(Fallback, options.fallback))) : layer
  return makeGlobalNode({
    service: Service,
    layer: options?.mode ? base.pipe(Layer.provide(Layer.succeed(Override, options.mode))) : base,
    deps: [FSUtil.node, Global.node],
  })
}

export const node = configured()
