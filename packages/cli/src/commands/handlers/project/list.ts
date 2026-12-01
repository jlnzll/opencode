import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/effect/service"
import { Effect } from "effect"
import { EOL } from "node:os"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServerConnection } from "../../../services/server-connection"
import { errorMessage } from "../../../util/error"

const handler = Effect.fn("cli.project.list")(function* (
  input: Runtime.Input<typeof Commands.commands.project.commands.list>,
) {
  const server = yield* ServerConnection.resolve()
  const client = OpenCode.make({ baseUrl: server.endpoint.url, headers: Service.headers(server.endpoint) })
  const projects = yield* Effect.tryPromise({
    try: (signal) => client.project.list({ archived: true }, { signal }),
    catch: (cause) => cause,
  })
  if (input.format === "table" && projects.length === 0) return
  process.stdout.write(
    (input.format === "json"
      ? JSON.stringify(
          projects.map((project) => ({
            id: project.id,
            directory: project.canonical,
            name: project.name,
            active: project.time.active,
            archived: project.time.archived,
          })),
          null,
          2,
        )
      : projects
          .map((project) => [project.id, project.canonical, new Date(project.time.active).toLocaleString()].join("\t"))
          .join(EOL)) + EOL,
  )
})

export default Runtime.handler(Commands.commands.project.commands.list, (input) =>
  handler(input).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
