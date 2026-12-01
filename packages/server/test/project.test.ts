import path from "node:path"
import { expect } from "bun:test"
import { Effect } from "effect"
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
