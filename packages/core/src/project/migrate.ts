export * as ProjectMigrate from "./migrate.js"

import { Context, Effect, Layer, Schema } from "effect"
import { and, eq, isNull, sql } from "drizzle-orm"
import path from "path"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { Database } from "../database/database.js"
import { LocationServiceMap } from "../location-service-map.js"
import { Project } from "../project.js"
import { AbsolutePath, RelativePath } from "../schema.js"
import { SessionExecution } from "../session/execution.js"
import { SessionSchema } from "../session/schema.js"
import { SessionTable } from "../session/sql.js"
import { DirectoryMode } from "./directory-mode.js"

/** A running Session would keep working under the Project it started in. */
export class BusyError extends Schema.TaggedError<BusyError>()("ProjectMigrate.BusyError", {
  sessionID: SessionSchema.ID,
}) {}

/** The environment sets the mode, so the config file cannot change it. */
export class FixedError extends Schema.TaggedError<FixedError>()("ProjectMigrate.FixedError", {}) {}

export interface Interface {
  /** Changes how directories find their Project. Sessions keep the Project they have until `migrate` runs. */
  readonly setMode: (
    mode: DirectoryMode.Mode,
  ) => Effect.Effect<DirectoryMode.Info, BusyError | FixedError | FSUtil.Error>
  /**
   * Gives every Session the Project its directory resolves to under the current mode, and makes the snapshots
   * taken under its previous Project available to the new one. Never runs on its own.
   */
  readonly migrate: () => Effect.Effect<{ readonly sessions: number }, BusyError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ProjectMigrate") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const mode = yield* DirectoryMode.Service
    const projects = yield* Project.Service
    const execution = yield* SessionExecution.Service
    const locations = yield* LocationServiceMap.Service
    const snapshots = path.join(global.data, "snapshot")

    const idle = Effect.gen(function* () {
      const [running] = yield* execution.active
      if (running) return yield* new BusyError({ sessionID: running })
    })

    // Snapshot stores are keyed by Project and repository checkout. Objects are named by their content, so copying
    // the ones the new store lacks keeps every earlier snapshot readable without touching the old store.
    const carry = Effect.fnUntraced(function* (from: Project.ID, to: Project.Resolved) {
      if (!to.vcs) return
      const checkout = Hash.fast(yield* fs.realPath(to.directory).pipe(Effect.orElseSucceed(() => to.directory)))
      const source = path.join(snapshots, from, checkout)
      const target = path.join(snapshots, to.id, checkout)
      // A Project ID can come from a file in the repository's git directory, so never follow one out of the store.
      if (path.dirname(path.dirname(source)) !== snapshots || path.dirname(path.dirname(target)) !== snapshots) return
      if (!(yield* fs.isDir(source))) return
      yield* fs
        .copy(source, target, { overwrite: false })
        .pipe(Effect.catch((error) => Effect.logWarning("snapshots not carried over", { source, target, error })))
    })

    return Service.of({
      setMode: Effect.fn("ProjectMigrate.setMode")(function* (next) {
        const current = yield* mode.current
        if (current.source === "env") return yield* new FixedError()
        if (current.mode === next) return current
        yield* idle
        yield* mode.set(next)
        // A cached Location would keep the Project it resolved under the previous mode.
        yield* Effect.forEach(yield* locations.keys, (ref) => locations.invalidate(ref), { discard: true })
        return yield* mode.current
      }),
      migrate: Effect.fn("ProjectMigrate.migrate")(function* () {
        yield* idle
        const rows = yield* db
          .select({ id: SessionTable.id, project: SessionTable.project_id, directory: SessionTable.directory })
          .from(SessionTable)
          // A workspace Session's directory is a path on another machine.
          .where(isNull(SessionTable.workspace_id))
          .all()
          .pipe(Effect.orDie)
        const moved = yield* Effect.forEach(
          Map.groupBy(rows, (row) => row.directory),
          Effect.fnUntraced(function* ([directory, sessions]) {
            const project = yield* projects.resolve(AbsolutePath.make(directory))
            const previous = [...new Set(sessions.map((session) => session.project))].filter((id) => id !== project.id)
            if (previous.length === 0) return 0
            yield* Effect.forEach(previous, (from) => carry(from, project), { discard: true })
            yield* db
              .update(SessionTable)
              .set({
                project_id: project.id,
                path: RelativePath.make(path.relative(project.directory, directory).replaceAll("\\", "/")),
                // Self-assignment suppresses the column's $onUpdate: reassignment is not activity.
                time_updated: sql`${SessionTable.time_updated}`,
              })
              .where(and(eq(SessionTable.directory, directory), isNull(SessionTable.workspace_id)))
              .run()
              .pipe(Effect.orDie)
            return sessions.filter((session) => session.project !== project.id).length
          }),
        )
        return { sessions: moved.reduce((total, count) => total + count, 0) }
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [
    Database.node,
    FSUtil.node,
    Global.node,
    DirectoryMode.node,
    Project.node,
    SessionExecution.node,
    LocationServiceMap.node,
  ],
})
