import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Effect } from "effect"
import { initRepo } from "../../core/test/fixture/git"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live("deletes a project with its sessions and reports missing and protected projects", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-project-remove-")))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const request = (pathname: string, init?: RequestInit) =>
      Effect.promise(() => server.fetch(new URL(pathname, "http://opencode.local"), init))
    const created = yield* request("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ location: { directory: tmp.path } }),
    })
    expect(created.status).toBe(200)
    const session: { data: { id: string; projectID: string } } = yield* Effect.promise(() => created.json())
    const project = `/api/project/${encodeURIComponent(session.data.projectID)}`

    expect((yield* request(project, { method: "DELETE" })).status).toBe(204)

    expect((yield* request(`/api/session/${session.data.id}`)).status).toBe(404)
    const projects = yield* request("/api/project?archived=true")
    const listed: { id: string }[] = yield* Effect.promise(() => projects.json())
    expect(listed.map((item) => item.id)).not.toContain(session.data.projectID)
    const missing = yield* request(project, { method: "DELETE" })
    expect(missing.status).toBe(404)
    expect(yield* Effect.promise(() => missing.json())).toMatchObject({ _tag: "ProjectNotFoundError" })
    const global = yield* request("/api/project/global", { method: "DELETE" })
    expect(global.status).toBe(409)
    expect(yield* Effect.promise(() => global.json())).toMatchObject({ _tag: "ConflictError" })
  }),
)

it.live("switches the project mode and migrates sessions to it", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-project-mode-")))
    const repo = path.join(tmp.path, "repo")
    const nested = path.join(repo, "packages", "app")
    yield* Effect.promise(async () => {
      await fs.mkdir(nested, { recursive: true })
      await initRepo(repo)
    })
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const request = (pathname: string, init?: RequestInit) =>
      Effect.promise(async () => {
        const response = await server.fetch(new URL(pathname, "http://opencode.local"), init)
        return { status: response.status, body: await response.json() }
      })
    const json = (method: string, body?: unknown) => ({
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    })
    const location = `/api/location?${new URLSearchParams({ "location[directory]": nested })}`
    const created = yield* request("/api/session", json("POST", { location: { directory: nested } }))
    const repository = (yield* request(location)).body.project

    expect((yield* request("/api/experimental/project/mode")).body).toEqual({ mode: "git", source: "default" })
    expect(repository.canonical).toBe(repo)
    expect(created.body.data.projectID).toBe(repository.id)

    const switched = yield* request("/api/experimental/project/mode", json("PUT", { mode: "directory" }))
    expect(switched).toEqual({ status: 200, body: { mode: "directory", source: "config" } })
    // The Location is resolved again under the new mode, while the Session keeps its project until migrated.
    const directory = (yield* request(location)).body.project
    expect(directory).toMatchObject({ canonical: nested, directory: repo })
    expect(directory.id).not.toBe(repository.id)
    expect((yield* request(`/api/session/${created.body.data.id}`)).body.data.projectID).toBe(repository.id)

    expect(yield* request("/api/experimental/project/migrate", { method: "POST" })).toEqual({
      status: 200,
      body: { sessions: 1 },
    })
    expect((yield* request(`/api/session/${created.body.data.id}`)).body.data.projectID).toBe(directory.id)
    expect((yield* request("/api/experimental/project/mode", json("PUT", { mode: "sideways" }))).status).toBe(400)
  }),
)
