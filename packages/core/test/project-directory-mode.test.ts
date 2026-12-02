import { $ } from "bun"
import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { FileAccess } from "@opencode/core/file-access"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { Project } from "@opencode/core/project"
import { DirectoryMode } from "@opencode/core/project/directory-mode"
import { ProjectMigrate } from "@opencode/core/project/migrate"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath, RelativePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionTable } from "@opencode/core/session/sql"
import { Snapshot } from "@opencode/core/snapshot"
import { Worktree } from "@opencode/core/worktree"
import { WorktreeTable } from "@opencode/core/worktree/sql"
import { Money } from "@opencode/schema/money"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { tempGlobalLayer } from "./fixture/global"
import { initGit } from "./fixture/git"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped, withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"

const projects = (mode?: DirectoryMode.Mode) =>
  testEffect(
    AppNodeBuilder.build(LayerNode.group([Project.node, Database.node, Bus.node]), [
      DirectoryMode.node.replace(DirectoryMode.configured({ mode })),
    ]),
  )

const sessions = (mode?: DirectoryMode.Mode, fallback?: DirectoryMode.Mode) =>
  testEffect(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        Bus.node,
        Global.node,
        SessionProjector.node,
        SessionInbox.node,
        Session.node,
        ProjectMigrate.node,
        Project.node,
        Worktree.node,
        DirectoryMode.node,
        LocationServiceMap.node,
      ]),
      [
        Global.node.replace(tempGlobalLayer),
        SessionExecution.node.replace(SessionExecution.noopLayer),
        offlineModels,
        ...(mode || fallback ? [DirectoryMode.node.replace(DirectoryMode.configured({ mode, fallback }))] : []),
      ],
    ),
  )

const abs = (value: string) => AbsolutePath.make(value)
const subpath = RelativePath.make("packages/app")
const file = RelativePath.make("packages/app/main.ts")

// A repository with a file in a package, one in a sibling package and one at the root.
async function repository(root: string) {
  const app = path.join(root, "packages", "app")
  const web = path.join(root, "packages", "web")
  await fs.mkdir(app, { recursive: true })
  await fs.mkdir(web)
  await Bun.write(path.join(root, "README.md"), "root\n")
  await Bun.write(path.join(app, "main.ts"), "one\n")
  await Bun.write(path.join(web, "index.ts"), "web\n")
  await initGit(root)
  await $`git add .`.cwd(root).quiet()
  await $`git commit -m root`.cwd(root).quiet()
  return { root, packages: path.join(root, "packages"), app, web }
}

describe("DirectoryMode.id", () => {
  test.each([
    ["letter case", path.win32, "C:\\Work\\Repo", "c:\\work\\repo", true],
    ["separators", path.win32, "C:\\Work\\Repo", "C:/Work/Repo", true],
    ["a trailing separator", path.win32, "C:\\Work\\Repo\\", "C:\\Work\\Repo", true],
    ["dot segments", path.win32, "C:\\Work\\Other\\..\\Repo", "C:\\Work\\Repo", true],
    ["a share's letter case", path.win32, "\\\\Server\\Share\\Repo", "\\\\server\\share\\repo\\", true],
    ["another drive", path.win32, "C:\\Work\\Repo", "D:\\Work\\Repo", false],
    ["a drive root and a folder on it", path.win32, "C:\\", "C:\\Work", false],
    ["a share and a local folder", path.win32, "\\\\Server\\Share\\Repo", "C:\\Share\\Repo", false],
    ["a child directory", path.win32, "C:\\Work\\Repo", "C:\\Work\\Repo\\src", false],
    ["letter case on a case-sensitive platform", path.posix, "/work/Repo", "/work/repo", false],
    ["a trailing separator on POSIX", path.posix, "/work/repo/", "/work/repo", true],
  ])("%s", (_, rules, left, right, same) => {
    expect(DirectoryMode.id(left, rules) === DirectoryMode.id(right, rules)).toBe(same)
    expect(DirectoryMode.owns(DirectoryMode.id(left, rules))).toBe(true)
    expect(DirectoryMode.short(DirectoryMode.id(left, rules))).toHaveLength(10)
  })
})

describe("Project.resolve in directory mode", () => {
  projects("directory").live("makes a repository's directories separate projects that share its VCS root", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const repo = yield* Effect.promise(() => repository(tmp.path))
      const project = yield* Project.Service
      const db = (yield* Database.Service).db

      const [root, parent, app, web] = yield* Effect.forEach(
        [repo.root, repo.packages, repo.app, repo.web],
        (directory) => project.resolve(abs(directory)),
      )
      const repeated = yield* project.resolve(abs(`${repo.app}${path.sep}`))

      expect(new Set([root.id, parent.id, app.id, web.id]).size).toBe(4)
      expect(repeated.id).toBe(app.id)
      expect([root, parent, app, web].map((item) => item.canonical)).toEqual(
        [repo.root, repo.packages, repo.app, repo.web].map(abs),
      )
      expect([root, parent, app, web].every((item) => DirectoryMode.owns(item.id))).toBe(true)
      expect([root, parent, app, web].map((item) => item.directory)).toEqual(Array(4).fill(abs(repo.root)))
      expect(app.vcs?.type).toBe("git")
      // The repository itself never becomes a project, and no directory claims its other checkouts.
      expect((yield* project.list()).map((item) => item.canonical).toSorted()).toEqual(
        [repo.root, repo.packages, repo.app, repo.web].map(abs).toSorted(),
      )
      expect((yield* db.select().from(WorktreeTable).all()).map((row) => [row.project_id, row.directory])).toEqual(
        expect.arrayContaining([[app.id, abs(repo.app)]]),
      )
      expect((yield* db.select().from(WorktreeTable).all()).every((row) => !row.strategy)).toBe(true)
    }),
  )

  projects().live("keeps a repository's directories in one project in git mode", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const repo = yield* Effect.promise(() => repository(tmp.path))
      const project = yield* Project.Service

      const resolved = yield* Effect.forEach([repo.root, repo.packages, repo.app, repo.web], (directory) =>
        project.resolve(abs(directory)),
      )

      expect(new Set(resolved.map((item) => item.id)).size).toBe(1)
      expect(resolved.every((item) => !DirectoryMode.owns(item.id) && item.canonical === abs(repo.root))).toBe(true)
    }),
  )

  projects("directory").live("gives a directory outside any repository its own project", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const notes = path.join(tmp.path, "notes")
      yield* Effect.promise(() => fs.mkdir(notes))
      const project = yield* Project.Service

      const outer = yield* project.resolve(abs(tmp.path))
      const inner = yield* project.resolve(abs(notes))

      expect(outer.id).not.toBe(inner.id)
      expect(inner).toEqual({
        id: DirectoryMode.id(notes),
        directory: abs(notes),
        canonical: abs(notes),
        vcs: undefined,
      })
      expect(inner.id).not.toBe(Project.ID.global)
    }),
  )

  projects("directory").live("treats a linked worktree as its own project on its own checkout", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const main = path.join(tmp.path, "main")
      const linked = path.join(tmp.path, "linked")
      yield* Effect.promise(async () => {
        await fs.mkdir(main)
        await repository(main)
        await $`git worktree add ${linked} -b linked`.cwd(main).quiet()
      })
      const project = yield* Project.Service

      const first = yield* project.resolve(abs(main))
      const second = yield* project.resolve(abs(linked))
      const nested = yield* project.resolve(abs(path.join(linked, "packages", "app")))

      expect(new Set([first.id, second.id, nested.id]).size).toBe(3)
      expect(second.directory).toBe(abs(linked))
      expect(nested.directory).toBe(abs(linked))
      expect(nested.canonical).toBe(abs(path.join(linked, "packages", "app")))
    }),
  )

  if (process.platform === "win32")
    projects("directory").live("finds the same project for another spelling of a Windows path", () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const repo = yield* Effect.promise(() => repository(tmp.path))
        const project = yield* Project.Service

        const first = yield* project.resolve(abs(repo.app))
        const upper = yield* project.resolve(abs(repo.app.toUpperCase()))
        const slashed = yield* project.resolve(abs(repo.app.replaceAll("\\", "/")))

        expect(upper.id).toBe(first.id)
        expect(slashed.id).toBe(first.id)
        expect((yield* project.list()).filter((item) => item.id === first.id)).toHaveLength(1)
      }),
    )
})

describe("DirectoryMode.Service", () => {
  sessions().live("reads and writes the mode in the global config", () =>
    Effect.gen(function* () {
      const mode = yield* DirectoryMode.Service
      const global = yield* Global.Service
      const file = path.join(global.config, "opencode.json")
      expect(yield* mode.current).toEqual({ mode: "git", source: "default" })

      yield* Effect.promise(() => Bun.write(file, '{\n  // kept\n  "shell": "pwsh"\n}\n'))
      yield* mode.set("directory")

      expect(yield* mode.current).toEqual({ mode: "directory", source: "config" })
      const written = yield* Effect.promise(() => Bun.file(file).text())
      expect(written).toContain("// kept")
      expect(written).toContain('"project_mode": "directory"')
    }),
  )

  sessions(undefined, "directory").live("starts in the build's default mode and lets the config change it", () =>
    Effect.gen(function* () {
      const mode = yield* DirectoryMode.Service
      expect(yield* mode.current).toEqual({ mode: "directory", source: "default" })

      yield* mode.set("git")

      expect(yield* mode.current).toEqual({ mode: "git", source: "config" })
    }),
  )

  sessions("directory").live("lets the environment win over the config and refuses to change it", () =>
    Effect.gen(function* () {
      const mode = yield* DirectoryMode.Service
      yield* mode.set("git")

      expect(yield* mode.current).toEqual({ mode: "directory", source: "env" })
      expect(yield* Effect.result((yield* ProjectMigrate.Service).setMode("git"))).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ProjectMigrate.FixedError" },
      })
    }),
  )
})

describe("FileAccess in directory mode", () => {
  const resolve = (directory: string, repo: string, projectID: Project.ID, target: string) =>
    FileAccess.Service.use((access) => access.resolve({ path: target })).pipe(
      Effect.provide(
        LayerNode.compile(FileAccess.node, {
          replacements: [
            Permission.node.replace(permissionLayer()),
            Location.node.replace(
              Layer.succeed(
                Location.Service,
                Location.Service.of({
                  directory: abs(directory),
                  workspaceID: undefined,
                  project: { id: projectID, directory: abs(repo), canonical: abs(directory) },
                  vcs: undefined,
                }),
              ),
            ),
          ],
        }),
      ),
    )

  testEffect(Layer.empty).live("ends the project at its directory, where git mode ends it at the repository", () =>
    withTempDir(({ path: repo }) =>
      Effect.gen(function* () {
        const app = path.join(repo, "packages", "app")
        yield* Effect.promise(() => fs.mkdir(app, { recursive: true }))

        const inside = yield* resolve(app, repo, DirectoryMode.id(app), "src/main.ts")
        const sibling = yield* resolve(app, repo, DirectoryMode.id(app), "../web/index.ts")
        const shared = yield* resolve(app, repo, Project.ID.make("repository"), "../web/index.ts")

        expect(inside.externalDirectory).toBeUndefined()
        expect(sibling.externalDirectory).toMatchObject({ directory: path.join(repo, "packages", "web") })
        expect(shared.externalDirectory).toBeUndefined()
      }),
    ),
  )
})

describe("Sessions in directory mode", () => {
  sessions("directory").live(
    "undoes a change in a repository's subdirectory and leaves the rest of the repository alone",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const repo = yield* Effect.promise(() => repository(path.join(tmp.path, "repo")))
        const session = yield* Session.Service
        const database = yield* Database.Service
        const bus = yield* Bus.Service
        const global = yield* Global.Service
        const created = yield* session.create({ location: { directory: abs(repo.app) } })
        expect(created.projectID).toBe(DirectoryMode.id(repo.app))
        expect(created.subpath).toBe(subpath)
        const prompt = yield* session.prompt({ sessionID: created.id, text: "Change the file", resume: false })
        yield* SessionInbox.promote(database.db, bus, created.id, "steer")

        yield* Effect.gen(function* () {
          yield* (yield* Plugin.Service).awaitActivation
          const snapshot = yield* Snapshot.Service
          const before = yield* snapshot.capture()
          if (!before) throw new Error("Initial snapshot missing")
          const assistantMessageID = SessionMessage.ID.create()
          yield* bus.publish(SessionEvent.Step.Started, {
            sessionID: created.id,
            assistantMessageID,
            agent: Agent.defaultID,
            model: { id: Model.ID.make("test-model"), providerID: Provider.ID.make("test-provider") },
            snapshot: before,
            started: 0,
          })
          yield* Effect.promise(async () => {
            await Bun.write(path.join(repo.app, "main.ts"), "two\n")
            await Bun.write(path.join(repo.web, "index.ts"), "edited elsewhere\n")
          })
          const after = yield* snapshot.capture()
          if (!after) throw new Error("Changed snapshot missing")
          const files = yield* snapshot.files({ from: before, to: after })
          // Paths stay relative to the repository, and only the opened directory is tracked.
          expect(files).toEqual([file])
          yield* bus.publish(SessionEvent.Step.Ended, {
            sessionID: created.id,
            assistantMessageID,
            finish: "stop",
            cost: Money.USD.zero,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            snapshot: after,
            files,
          })
          expect((yield* session.diff({ sessionID: created.id })).map((file) => file.file)).toEqual([
            "packages/app/main.ts",
          ])

          const reverted = yield* session.revert.stage({ sessionID: created.id, messageID: prompt.id })

          expect(reverted.files?.map((file) => file.file)).toEqual([file])
          expect(yield* Effect.promise(() => Bun.file(path.join(repo.app, "main.ts")).text())).toBe("one\n")
          expect(yield* Effect.promise(() => Bun.file(path.join(repo.web, "index.ts")).text())).toBe(
            "edited elsewhere\n",
          )
          expect(yield* Effect.promise(() => fs.readdir(path.join(global.data, "snapshot")))).toEqual([
            created.projectID,
          ])
        }).pipe(Effect.provide(LocationServiceMap.Service.get(created.location)))
      }),
    // Real Location/plugin startup and Git snapshots can exceed five seconds under CI load.
    { timeout: 30_000 },
  )

  sessions("directory").live(
    "keeps a checkout made for a directory project in that project and lists none it did not make",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const repo = yield* Effect.promise(() => repository(path.join(tmp.path, "repo")))
        const linked = path.join(tmp.path, "linked")
        yield* Effect.promise(() => $`git worktree add ${linked} -b linked`.cwd(repo.root).quiet())
        const project = yield* Project.Service
        const worktrees = yield* Worktree.Service
        const owner = yield* project.resolve(abs(repo.root))

        yield* worktrees.refresh({ projectID: owner.id })
        expect(yield* worktrees.list({ projectID: owner.id })).toEqual([{ directory: abs(repo.root) }])

        const created = yield* worktrees.create({ projectID: owner.id, name: "feature" })
        const checkout = yield* project.resolve(created.directory)

        expect(checkout).toMatchObject({ id: owner.id, directory: created.directory, canonical: abs(repo.root) })
        // Only the checkout itself: a folder inside it, and a checkout made outside OpenCode, are opened as themselves.
        expect((yield* project.resolve(abs(path.join(created.directory, "packages", "app")))).id).not.toBe(owner.id)
        expect((yield* project.resolve(abs(linked))).id).toBe(DirectoryMode.id(linked))
      }),
    { timeout: 30_000 },
  )

  sessions().live(
    "migrates sessions to their directory's project and back, keeping earlier snapshots restorable",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const repo = yield* Effect.promise(() => repository(path.join(tmp.path, "repo")))
        const session = yield* Session.Service
        const migrate = yield* ProjectMigrate.Service
        const db = (yield* Database.Service).db
        const root = yield* session.create({ location: { directory: abs(repo.root) } })
        const app = yield* session.create({ location: { directory: abs(repo.app) } })
        const child = yield* session.create({ parentID: app.id })
        expect(app.projectID).toBe(root.projectID)
        // Uncommitted content, so the snapshot's objects exist nowhere but in the repository project's store.
        yield* Effect.promise(() => Bun.write(path.join(repo.app, "main.ts"), "draft\n"))
        const before = yield* snapshots(app, (snapshot) => snapshot.capture())
        if (!before) throw new Error("Initial snapshot missing")
        const updated = () =>
          db
            .select({ time: SessionTable.time_updated })
            .from(SessionTable)
            .where(eq(SessionTable.id, app.id))
            .get()
            .pipe(Effect.map((row) => row?.time))
        const stamp = yield* updated()

        // Switching the mode alone moves nothing.
        expect(yield* migrate.setMode("directory")).toEqual({ mode: "directory", source: "config" })
        expect((yield* session.get(app.id)).projectID).toBe(root.projectID)

        expect(yield* migrate.migrate()).toEqual({ sessions: 3 })
        expect((yield* session.get(root.id)).projectID).toBe(DirectoryMode.id(repo.root))
        expect(yield* session.get(app.id)).toMatchObject({ projectID: DirectoryMode.id(repo.app), subpath })
        expect((yield* session.get(child.id)).projectID).toBe(DirectoryMode.id(repo.app))
        expect(yield* updated()).toBe(stamp)
        expect(yield* migrate.migrate()).toEqual({ sessions: 0 })

        yield* Effect.promise(() => Bun.write(path.join(repo.app, "main.ts"), "two\n"))
        yield* snapshots(app, (snapshot) => snapshot.restore({ files: new Map([[file, before]]) }))
        expect(yield* Effect.promise(() => Bun.file(path.join(repo.app, "main.ts")).text())).toBe("draft\n")

        yield* migrate.setMode("git")
        expect(yield* migrate.migrate()).toEqual({ sessions: 3 })
        expect(yield* session.get(app.id)).toMatchObject({ projectID: root.projectID, subpath })
      }),
    { timeout: 30_000 },
  )
})

// Runs against the Session's Location once its plugins are up, as a turn would.
function snapshots<A, E>(session: Session.Info, use: (snapshot: Snapshot.Interface) => Effect.Effect<A, E>) {
  return Effect.gen(function* () {
    yield* (yield* Plugin.Service).awaitActivation
    return yield* use(yield* Snapshot.Service)
  }).pipe(Effect.provide(LocationServiceMap.Service.get(session.location)))
}
