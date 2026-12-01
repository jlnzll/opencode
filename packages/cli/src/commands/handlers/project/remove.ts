import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/effect/service"
import { Effect } from "effect"
import { EOL } from "node:os"
import path from "node:path"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServerConnection } from "../../../services/server-connection"
import { errorMessage } from "../../../util/error"

const handler = Effect.fn("cli.project.remove")(function* (
  input: Runtime.Input<typeof Commands.commands.project.commands.remove>,
) {
  const server = yield* ServerConnection.resolve()
  const client = OpenCode.make({ baseUrl: server.endpoint.url, headers: Service.headers(server.endpoint) })
  const projects = yield* Effect.tryPromise({
    try: (signal) => client.project.list({ archived: true }, { signal }),
    catch: (cause) => cause,
  })
  // Matched against the list, not resolved through the server: resolving a directory would create its project.
  const directory = normalize(path.resolve(input.project))
  const project =
    projects.find((item) => item.id === input.project) ??
    projects.find((item) => normalize(item.canonical) === directory)
  if (!project) return yield* Effect.fail(new Error(`Project not found: ${input.project}`))
  yield* Effect.tryPromise({
    try: (signal) => client.project.remove({ projectID: project.id }, { signal }),
    catch: (cause) => cause,
  })
  process.stdout.write(`Project ${project.id} deleted (${project.canonical})${EOL}`)
})

function normalize(directory: string) {
  const normalized = path.normalize(directory).replace(/[\\/]+$/, "")
  return process.platform === "win32" ? normalized.toLowerCase() : normalized
}

export default Runtime.handler(Commands.commands.project.commands.remove, (input) =>
  handler(input).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
