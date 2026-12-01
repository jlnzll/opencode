import { Project } from "@opencode/core/project"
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
    ),
)
