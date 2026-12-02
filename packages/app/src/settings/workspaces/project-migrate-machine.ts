/** How long the server may take to move every session. */
export const PROJECT_MIGRATE_TIMEOUT_MS = 60_000

export type ProjectMigrateFailure =
  /** The server refused because a session is running. */
  | { readonly kind: "busy" }
  | { readonly kind: "failed"; readonly message: string | undefined }
  | { readonly kind: "timed-out" }

/** Moving sessions to the project mode's projects, one run at a time. A result whose attempt is not current is stale. */
export type ProjectMigrateState =
  | { readonly status: "idle"; readonly issued: number }
  | { readonly status: "confirming"; readonly issued: number; readonly attempt: number }
  | { readonly status: "running"; readonly issued: number; readonly attempt: number }
  | { readonly status: "disposed" }

export type ProjectMigrateEvent =
  | { readonly type: "requested" }
  /** The confirmation closed. Its dialog reports this after its exit animation, possibly after it was accepted. */
  | { readonly type: "confirm.cancelled"; readonly attempt: number }
  | { readonly type: "confirm.accepted"; readonly attempt: number }
  | { readonly type: "succeeded"; readonly attempt: number }
  | { readonly type: "failed"; readonly attempt: number; readonly failure: ProjectMigrateFailure }
  | { readonly type: "timed-out"; readonly attempt: number }
  | { readonly type: "disposed" }

export type ProjectMigrateEffect =
  | { readonly type: "open.confirm"; readonly attempt: number }
  /** Starts the run's timeout, then asks the server to move the sessions. */
  | { readonly type: "run"; readonly attempt: number; readonly timeoutMs: number }
  | { readonly type: "timer.stop"; readonly attempt: number }
  /** Sessions changed project on the server, so everything this client has loaded is read again. */
  | { readonly type: "reload" }
  | { readonly type: "toast.failed"; readonly failure: ProjectMigrateFailure }

export type ProjectMigrateTransition = {
  readonly state: ProjectMigrateState
  readonly effects: readonly ProjectMigrateEffect[]
}

const NONE: readonly ProjectMigrateEffect[] = []

export function createProjectMigrateState(): ProjectMigrateState {
  return { status: "idle", issued: 0 }
}

export function transitionProjectMigrate(
  state: ProjectMigrateState,
  event: ProjectMigrateEvent,
): ProjectMigrateTransition {
  if (state.status === "disposed") {
    // The sessions moved after the owner went away; what this client loaded is stale all the same.
    if (event.type === "succeeded") return { state, effects: [{ type: "reload" }] }

    return { state, effects: NONE }
  }

  if (event.type === "disposed")
    return {
      state: { status: "disposed" },
      effects: state.status === "running" ? [{ type: "timer.stop", attempt: state.attempt }] : NONE,
    }

  // A run that timed out and succeeded later still moved the sessions.
  if (event.type === "succeeded" && !(state.status === "running" && state.attempt === event.attempt))
    return { state, effects: [{ type: "reload" }] }

  if (state.status === "idle") {
    if (event.type !== "requested") return { state, effects: NONE }
    const attempt = state.issued + 1

    return { state: { status: "confirming", issued: attempt, attempt }, effects: [{ type: "open.confirm", attempt }] }
  }

  if (!("attempt" in event) || event.attempt !== state.attempt) return { state, effects: NONE }
  const idle: ProjectMigrateState = { status: "idle", issued: state.issued }

  if (state.status === "confirming") {
    if (event.type === "confirm.cancelled") return { state: idle, effects: NONE }

    if (event.type !== "confirm.accepted") return { state, effects: NONE }
    const attempt = state.issued + 1

    return {
      state: { status: "running", issued: attempt, attempt },
      effects: [{ type: "run", attempt, timeoutMs: PROJECT_MIGRATE_TIMEOUT_MS }],
    }
  }

  const stop: ProjectMigrateEffect = { type: "timer.stop", attempt: state.attempt }

  if (event.type === "succeeded") return { state: idle, effects: [stop, { type: "reload" }] }

  if (event.type === "failed") return { state: idle, effects: [stop, { type: "toast.failed", failure: event.failure }] }

  if (event.type === "timed-out")
    return { state: idle, effects: [stop, { type: "toast.failed", failure: { kind: "timed-out" } }] }

  return { state, effects: NONE }
}

export function isProjectMigrateBusy(state: ProjectMigrateState) {
  return state.status === "confirming" || state.status === "running"
}

export function isProjectMigrateRunning(state: ProjectMigrateState) {
  return state.status === "running"
}
