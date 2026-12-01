export * as ProjectRemove from "./remove.js"

import { Context, Effect, Layer, Option, Schema } from "effect"
import { eq } from "drizzle-orm"
import path from "path"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { AutomationTable } from "../automation/sql.js"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { Location } from "../location.js"
import { LocationServiceMap } from "../location-service-map.js"
import { Project } from "../project.js"
import { Session } from "../session.js"
import { SessionExecution } from "../session/execution.js"
import { SessionStore } from "../session/store.js"
import { ProjectSchema } from "./schema.js"
import { ProjectTable } from "./sql.js"

/** The global Project owns every Session without a Project of its own, so it stays. */
export class ProtectedError extends Schema.TaggedError<ProtectedError>()("ProjectRemove.ProtectedError", {
  projectID: Project.ID,
}) {}

export class BusyError extends Schema.TaggedError<BusyError>()("ProjectRemove.BusyError", {
  projectID: Project.ID,
  sessionID: Session.ID,
}) {}

export interface Interface {
  /**
   * Deletes the Project with its Sessions, saved permissions, automations and stored snapshots. Files in the
   * Project's directories, its worktrees included, are left alone.
   */
  readonly remove: (projectID: Project.ID) => Effect.Effect<void, Project.NotFoundError | ProtectedError | BusyError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ProjectRemove") {}

// Stores under the data directory with one folder per Project.
const stores = ["snapshot", "shell"]

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const bus = yield* Bus.Service
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const sessions = yield* Session.Service
    const store = yield* SessionStore.Service
    const execution = yield* SessionExecution.Service
    const locations = yield* LocationServiceMap.Service

    const loaded = (projectID: Project.ID) =>
      Effect.gen(function* () {
        const refs = yield* locations.keys
        return yield* Effect.filter(refs, (ref) =>
          locations.contextEffectOption(ref).pipe(
            Effect.map(
              Option.match({
                onNone: () => false,
                onSome: (context) => Context.get(context, Location.Service).project.id === projectID,
              }),
            ),
            Effect.scoped,
            Effect.orElseSucceed(() => false),
          ),
        )
      })

    return Service.of({
      remove: Effect.fn("ProjectRemove.remove")(function* (projectID) {
        if (projectID === Project.ID.global) return yield* new ProtectedError({ projectID })
        const row = yield* db
          .select({ id: ProjectTable.id })
          .from(ProjectTable)
          .where(eq(ProjectTable.id, projectID))
          .get()
          .pipe(Effect.orDie)
        if (!row) return yield* new Project.NotFoundError({ projectID })
        const owned = yield* store.list({ project: projectID })
        const active = yield* execution.active
        const running = owned.find((session) => active.has(session.id))
        if (running) return yield* new BusyError({ projectID, sessionID: running.id })
        // Session.remove clears what the foreign keys cannot reach: event streams, jobs and blobs. It takes a
        // Session's children with it, so a later entry may already be gone.
        yield* Effect.forEach(
          owned,
          (session) => sessions.remove(session.id).pipe(Effect.catchTag("Session.NotFoundError", () => Effect.void)),
          { concurrency: 1, discard: true },
        )
        // A cached Location would keep handing out the deleted Project's ID.
        yield* Effect.forEach(yield* loaded(projectID), (ref) => locations.invalidate(ref), { discard: true })
        // Automations have no foreign key, and one that fires later would bring the Project back.
        yield* db.delete(AutomationTable).where(eq(AutomationTable.project_id, projectID)).run().pipe(Effect.orDie)
        yield* db.delete(ProjectTable).where(eq(ProjectTable.id, projectID)).run().pipe(Effect.orDie)
        yield* Effect.forEach(
          stores
            .map((name) => ({ root: path.join(global.data, name), target: path.join(global.data, name, projectID) }))
            // A Project ID can come from a file in the repository's git directory, so never follow one out of the store.
            .filter((item) => path.dirname(item.target) === item.root),
          (item) =>
            fs
              .remove(item.target, { recursive: true, force: true })
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("project store not removed", { directory: item.target, error }),
                ),
              ),
          { discard: true },
        )
        yield* bus.publish(ProjectSchema.Event.Removed, { projectID })
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [
    Database.node,
    Bus.node,
    FSUtil.node,
    Global.node,
    Session.node,
    SessionStore.node,
    SessionExecution.node,
    LocationServiceMap.node,
  ],
})
