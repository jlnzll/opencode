import { Project } from "@opencode/core/project"
import { DirectoryMode } from "@opencode/core/project/directory-mode"
import { ProjectMigrate } from "@opencode/core/project/migrate"
import { ProjectRemove } from "@opencode/core/project/remove"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { ConflictError, ProjectNotFoundError } from "@opencode/protocol/errors"

export const ProjectHandler = HttpApiBuilder.group(Api, "server.project", (handlers) =>
  handlers
    .handle("project.list", (ctx) => Project.Service.use((project) => project.list(ctx.query)))
    .handle("project.update", (ctx) =>
      Project.Service.use((project) =>
        project.update({ ...ctx.payload, projectID: ctx.params.projectID }).pipe(
          Effect.mapError(
            () =>
              new ProjectNotFoundError({
                projectID: ctx.params.projectID,
                message: `Project not found: ${ctx.params.projectID}`,
              }),
          ),
        ),
      ),
    )
    .handle("project.remove", (ctx) =>
      ProjectRemove.Service.use((project) =>
        project.remove(ctx.params.projectID).pipe(
          Effect.catchTags({
            "Project.NotFoundError": () =>
              new ProjectNotFoundError({
                projectID: ctx.params.projectID,
                message: `Project not found: ${ctx.params.projectID}`,
              }),
            "ProjectRemove.ProtectedError": () =>
              new ConflictError({
                resource: ctx.params.projectID,
                message: "The global project cannot be deleted",
              }),
            "ProjectRemove.BusyError": (error) =>
              new ConflictError({
                resource: error.sessionID,
                message: `Project has a running session: ${error.sessionID}`,
              }),
          }),
          Effect.as(HttpApiSchema.NoContent.make()),
        ),
      ),
    )
    .handle("project.mode", () => DirectoryMode.Service.use((mode) => mode.current))
    .handle("project.setMode", (ctx) =>
      ProjectMigrate.Service.use((project) =>
        project.setMode(ctx.payload.mode).pipe(
          Effect.catchTags({
            "ProjectMigrate.BusyError": running,
            "ProjectMigrate.FixedError": () =>
              new ConflictError({ message: "OPENCODE_PROJECT_MODE sets the project mode" }),
          }),
          Effect.orDie,
        ),
      ),
    )
    .handle("project.migrate", () =>
      ProjectMigrate.Service.use((project) =>
        project.migrate().pipe(Effect.catchTag("ProjectMigrate.BusyError", running)),
      ),
    ),
)

function running(error: ProjectMigrate.BusyError) {
  return new ConflictError({ resource: error.sessionID, message: `A session is running: ${error.sessionID}` })
}
