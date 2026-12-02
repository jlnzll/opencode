import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/effect/service"
import { Effect, Option } from "effect"
import { EOL } from "node:os"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServerConnection } from "../../../services/server-connection"
import { errorMessage } from "../../../util/error"

const handler = Effect.fn("cli.project.mode")(function* (
  input: Runtime.Input<typeof Commands.commands.project.commands.mode>,
) {
  const server = yield* ServerConnection.resolve()
  const client = OpenCode.make({ baseUrl: server.endpoint.url, headers: Service.headers(server.endpoint) })
  const info = yield* Effect.tryPromise({
    try: (signal) =>
      Option.match(input.mode, {
        onNone: () => client.experimental.project.mode({ signal }),
        onSome: (mode) => client.experimental.project.setMode({ mode }, { signal }),
      }),
    catch: (cause) => cause,
  })
  process.stdout.write(`${info.mode} (${info.source})${EOL}`)
})

export default Runtime.handler(Commands.commands.project.commands.mode, (input) =>
  handler(input).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
