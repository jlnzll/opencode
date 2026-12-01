import { Project } from "@opencode/schema/project"
import { Schema, SchemaGetter, Struct } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { ConflictError, ProjectNotFoundError } from "../errors.js"

const root = "/api/project"
const UpdatePayload = Schema.Struct(Struct.omit(Project.UpdateInput.fields, ["projectID"]))
const BooleanFromString = Schema.Literals(["true", "false"]).pipe(
  Schema.decodeTo(Schema.Boolean, {
    decode: SchemaGetter.transform((value) => value === "true"),
    encode: SchemaGetter.transform((value): "true" | "false" => (value ? "true" : "false")),
  }),
)

export const ProjectGroup = HttpApiGroup.make("server.project")
  .add(
    HttpApiEndpoint.get("project.list", root, {
      query: Schema.Struct({
        archived: BooleanFromString.pipe(Schema.optional).annotateKey({
          description: "Set to true to include archived projects.",
        }),
      }),
      success: Schema.Array(Project.Info),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "project.list",
        summary: "List projects",
        description: "List known projects. Archived projects are excluded unless archived=true.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.patch("project.update", `${root}/:projectID`, {
      params: { projectID: Project.ID },
      payload: UpdatePayload,
      success: Project.Info,
      error: ProjectNotFoundError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "project.update",
        summary: "Update project",
        description: "Update the project canonical directory, display metadata, and workspace commands.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("project.remove", `${root}/:projectID`, {
      params: { projectID: Project.ID },
      success: HttpApiSchema.NoContent,
      error: [ProjectNotFoundError, ConflictError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "project.remove",
        summary: "Delete project",
        description:
          "Delete a project with every session in it. Files in its directories are kept. Fails with a conflict while one of its sessions is running.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("project.mode", `/api/experimental/project/mode`, {
      success: Project.ModeInfo,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.mode",
        summary: "Get project mode",
        description:
          "Experimental: may change without compatibility guarantees. Return how directories find their project.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("project.setMode", `/api/experimental/project/mode`, {
      payload: Schema.Struct({ mode: Project.Mode }),
      success: Project.ModeInfo,
      error: ConflictError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.setMode",
        summary: "Set project mode",
        description:
          "Experimental: may change without compatibility guarantees. Write the project mode to the global configuration. Sessions keep their project until they are migrated. Fails with a conflict while a session is running or while the environment sets the mode.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("project.migrate", `/api/experimental/project/migrate`, {
      success: Project.MigrateResult,
      error: ConflictError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.migrate",
        summary: "Migrate sessions to the project mode",
        description:
          "Experimental: may change without compatibility guarantees. Give every session the project its directory resolves to under the current project mode. Fails with a conflict while a session is running.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "project",
      description: "Project routes.",
    }),
  )
