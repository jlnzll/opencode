import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer, Stream } from "effect"
import { Automation } from "@opencode/schema/automation"
import { PermissionSaved } from "@opencode/schema/permission-saved"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { AutomationTable } from "@opencode/core/automation/sql"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { EventSequenceTable } from "@opencode/core/event/sql"
import { Instance } from "@opencode/core/instance/service"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { PermissionTable } from "@opencode/core/permission/sql"
import { Project } from "@opencode/core/project"
import { ProjectRemove } from "@opencode/core/project/remove"
import { ProjectSchema } from "@opencode/core/project/schema"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionTable } from "@opencode/core/session/sql"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const running = new Set<Session.ID>()
const execution = Layer.succeed(
  SessionExecution.Service,
  SessionExecution.Service.of({
    active: Effect.sync(() => new Set(running)),
    isActive: (sessionID) => Effect.sync(() => running.has(sessionID)),
    resume: () => Effect.void,
    wake: () => Effect.void,
    interrupt: () => Effect.succeed(false),
    awaitIdle: () => Effect.void,
  }),
)
const transport = Layer.succeed(
  SessionModelTransport.Service,
  SessionModelTransport.Service.of({
    bind: () => ({ execute: () => Effect.die("Unexpected WebSocket execution") }),
    close: () => Effect.void,
    closeAll: Effect.void,
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      Global.node,
      Project.node,
      Session.node,
      ProjectRemove.node,
      Instance.node,
      LocationServiceMap.node,
    ]),
    [SessionExecution.node.replace(execution), SessionModelTransport.node.replace(transport), offlineModels],
  ),
)

const directory = Effect.fnUntraced(function* () {
  const temporary = yield* tmpdirScoped()
  return Location.Ref.make({ directory: AbsolutePath.make(temporary.path) })
})

const exists = (target: string) =>
  Effect.promise(() =>
    fs.stat(target).then(
      () => true,
      () => false,
    ),
  )

const automation = (projectID: Project.ID, location: Location.Ref) => ({
  id: Automation.ID.create(),
  project_id: projectID,
  directory: location.directory,
  name: "nightly",
  action: { type: "shell" as const, command: "true" },
  trigger: { type: "every" as const, every: "1 hour" },
  tz: "UTC",
  time_created: 1,
  time_updated: 1,
})

describe("ProjectRemove.remove", () => {
  it.effect("deletes the project's sessions, rules, automations and stores and keeps other projects", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const bus = yield* Bus.Service
      const global = yield* Global.Service
      const sessions = yield* Session.Service
      const locations = yield* LocationServiceMap.Service
      const removed = yield* directory()
      const kept = yield* directory()
      const parent = yield* sessions.create({ location: removed })
      const child = yield* sessions.create({ parentID: parent.id })
      const other = yield* sessions.create({ location: kept })
      expect(other.projectID).not.toBe(parent.projectID)
      yield* db
        .insert(PermissionTable)
        .values(
          [parent.projectID, other.projectID].map((projectID) => ({
            id: PermissionSaved.ID.create(),
            project_id: projectID,
            action: "edit",
            resource: "*",
            time_created: 1,
            time_updated: 1,
          })),
        )
        .run()
      yield* db
        .insert(AutomationTable)
        .values([automation(parent.projectID, removed), automation(other.projectID, kept)])
        .run()
      const stores = ["snapshot", "shell"].flatMap((name) =>
        [parent.projectID, other.projectID].map((projectID) => path.join(global.data, name, projectID)),
      )
      yield* Effect.promise(() =>
        Promise.all(stores.map((store) => fs.mkdir(path.join(store, "nested"), { recursive: true }))),
      )
      yield* Effect.acquireRelease(locations.contextEffect(removed), () => locations.invalidate(removed))
      yield* Effect.acquireRelease(locations.contextEffect(kept), () => locations.invalidate(kept))
      const events: Project.ID[] = []
      yield* bus.subscribe(ProjectSchema.Event.Removed).pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event.data.projectID))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* (yield* ProjectRemove.Service).remove(parent.projectID)

      expect((yield* db.select({ id: ProjectTable.id }).from(ProjectTable).all()).map((row) => row.id)).toEqual([
        other.projectID,
      ])
      expect((yield* db.select({ id: SessionTable.id }).from(SessionTable).all()).map((row) => row.id)).toEqual([
        other.id,
      ])
      expect(
        (yield* db.select({ id: EventSequenceTable.aggregate_id }).from(EventSequenceTable).all())
          .map((row) => row.id)
          .filter((id) => id === parent.id || id === child.id),
      ).toEqual([])
      expect(
        (yield* db.select({ project: PermissionTable.project_id }).from(PermissionTable).all()).map(
          (row) => row.project,
        ),
      ).toEqual([other.projectID])
      expect(
        (yield* db.select({ project: AutomationTable.project_id }).from(AutomationTable).all()).map(
          (row) => row.project,
        ),
      ).toEqual([other.projectID])
      expect(yield* Effect.forEach(stores, exists)).toEqual([false, true, false, true])
      expect(yield* locations.keys).toEqual([LocationServiceMap.canonical(kept)])
      expect(yield* exists(removed.directory)).toBe(true)
      yield* Effect.yieldNow
      expect(events).toEqual([parent.projectID])
    }),
  )

  it.effect("refuses a project with a running session and leaves it untouched", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ location: yield* directory() })
      running.add(session.id)
      yield* Effect.addFinalizer(() => Effect.sync(() => running.clear()))

      expect(yield* Effect.result((yield* ProjectRemove.Service).remove(session.projectID))).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ProjectRemove.BusyError", projectID: session.projectID, sessionID: session.id },
      })
      expect((yield* sessions.get(session.id)).id).toBe(session.id)
    }),
  )

  it.effect("refuses the global project and fails for an unknown one", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectRemove.Service
      const missing = Project.ID.make("missing")

      expect(yield* Effect.result(projects.remove(Project.ID.global))).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ProjectRemove.ProtectedError" },
      })
      expect(yield* Effect.result(projects.remove(missing))).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "Project.NotFoundError", projectID: missing },
      })
    }),
  )

  it.effect("never removes a directory outside the project stores", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const global = yield* Global.Service
      // The ID a hostile `opencode` file in a git directory would produce: it resolves to a sibling of the stores.
      const projectID = Project.ID.make(path.join("..", "outside"))
      const outside = path.join(global.data, "outside")
      yield* Effect.promise(() => fs.mkdir(outside, { recursive: true }))
      yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(outside, { recursive: true, force: true })))
      yield* db
        .insert(ProjectTable)
        .values({
          id: projectID,
          worktree: AbsolutePath.make(outside),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
        })
        .run()

      yield* (yield* ProjectRemove.Service).remove(projectID)

      expect(yield* exists(outside)).toBe(true)
      expect(yield* db.select({ id: ProjectTable.id }).from(ProjectTable).all()).toEqual([])
    }),
  )
})
