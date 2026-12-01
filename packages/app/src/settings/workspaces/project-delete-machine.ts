/** How long the confirmation counts the project's sessions before it offers Retry. */
export const PROJECT_INSPECT_TIMEOUT_MS = 15_000

/** How long the server may take to delete the project and its sessions. */
export const PROJECT_DELETE_TIMEOUT_MS = 60_000

export type ProjectDeleteTarget = {
  readonly server: string
  readonly id: string
  readonly directory: string
  readonly name: string
}

/** The confirmation's check, which must pass before Delete: `blocked` while a tab of this window shows the project. */
export type ProjectDeletePreflight =
  | { readonly status: "blocked" }
  | { readonly status: "checking"; readonly checkAttempt: number }
  | { readonly status: "ready"; readonly sessions: number }
  | { readonly status: "failed" }

export type ProjectDeleteFailure =
  /** The server refused because a session of the project is running. */
  | { readonly kind: "busy" }
  | { readonly kind: "failed"; readonly message: string | undefined }
  | { readonly kind: "timed-out" }

/**
 * Deleting a project from the app, one at a time. Attempts come from `issued`: a confirmation, each count of its
 * sessions and the removal take one, and a result whose attempt the state no longer holds is stale.
 */
export type ProjectDeleteState =
  | { readonly status: "idle"; readonly issued: number }
  | {
      readonly status: "confirming"
      readonly issued: number
      readonly attempt: number
      readonly target: ProjectDeleteTarget
      readonly preflight: ProjectDeletePreflight
    }
  | {
      readonly status: "deleting"
      readonly issued: number
      readonly attempt: number
      readonly target: ProjectDeleteTarget
    }
  | { readonly status: "disposed" }

export type ProjectDeleteEvent =
  /** `open` says a tab of this window shows the project. */
  | { readonly type: "confirm.opened"; readonly target: ProjectDeleteTarget; readonly open: boolean }
  | { readonly type: "inspect.succeeded"; readonly attempt: number; readonly sessions: number }
  | { readonly type: "inspect.failed"; readonly attempt: number }
  | { readonly type: "inspect.timed-out"; readonly attempt: number }
  /** Retry in the confirmation; `attempt` is the confirmation's. */
  | { readonly type: "inspect.retried"; readonly attempt: number }
  /** The confirmation closed. Its dialog reports this after its exit animation, possibly after another one opened. */
  | { readonly type: "confirm.cancelled"; readonly attempt: number }
  | { readonly type: "confirm.accepted"; readonly attempt: number }
  | { readonly type: "delete.succeeded"; readonly attempt: number; readonly target: ProjectDeleteTarget }
  | { readonly type: "delete.failed"; readonly attempt: number; readonly failure: ProjectDeleteFailure }
  | { readonly type: "delete.timed-out"; readonly attempt: number }
  | { readonly type: "disposed" }

export type ProjectDeleteEffect =
  | { readonly type: "open.confirm"; readonly attempt: number; readonly target: ProjectDeleteTarget }
  /** Starts the count's timeout and lists the project's sessions with a signal that `inspect.stop` aborts. */
  | {
      readonly type: "inspect.run"
      readonly attempt: number
      readonly target: ProjectDeleteTarget
      readonly timeoutMs: number
    }
  | { readonly type: "inspect.stop"; readonly attempt: number }
  /** Starts the removal's timeout, then asks the server to delete the project. */
  | {
      readonly type: "delete.run"
      readonly attempt: number
      readonly target: ProjectDeleteTarget
      readonly timeoutMs: number
    }
  | { readonly type: "delete.timer.stop"; readonly attempt: number }
  /** Drops the project from this client's lists and caches. */
  | { readonly type: "finalize.removed"; readonly target: ProjectDeleteTarget }
  | { readonly type: "toast.failed"; readonly failure: ProjectDeleteFailure }

export type ProjectDeleteTransition = {
  readonly state: ProjectDeleteState
  readonly effects: readonly ProjectDeleteEffect[]
}

const NONE: readonly ProjectDeleteEffect[] = []

export function createProjectDeleteState(): ProjectDeleteState {
  return { status: "idle", issued: 0 }
}

export function transitionProjectDelete(state: ProjectDeleteState, event: ProjectDeleteEvent): ProjectDeleteTransition {
  if (state.status === "disposed") {
    // The server deleted it after the owner went away; the lists and caches still follow.
    if (event.type === "delete.succeeded")
      return { state, effects: [{ type: "finalize.removed", target: event.target }] }

    return { state, effects: NONE }
  }

  if (event.type === "disposed") {
    if (state.status === "deleting")
      return { state: { status: "disposed" }, effects: [{ type: "delete.timer.stop", attempt: state.attempt }] }

    return { state: { status: "disposed" }, effects: state.status === "confirming" ? stopCheck(state) : NONE }
  }

  // A removal that timed out and succeeded later still deleted the project.
  if (event.type === "delete.succeeded" && !(state.status === "deleting" && state.attempt === event.attempt))
    return { state, effects: [{ type: "finalize.removed", target: event.target }] }

  if (state.status === "idle") {
    if (event.type !== "confirm.opened") return { state, effects: NONE }
    const attempt = state.issued + 1
    const open: ProjectDeleteEffect = { type: "open.confirm", attempt, target: event.target }

    if (event.open)
      return {
        state: {
          status: "confirming",
          issued: attempt,
          attempt,
          target: event.target,
          preflight: { status: "blocked" },
        },
        effects: [open],
      }
    const check = attempt + 1

    return {
      state: {
        status: "confirming",
        issued: check,
        attempt,
        target: event.target,
        preflight: { status: "checking", checkAttempt: check },
      },
      effects: [open, inspectRun(check, event.target)],
    }
  }

  if (state.status === "confirming") return confirming(state, event)

  if (!("attempt" in event) || event.attempt !== state.attempt) return { state, effects: NONE }
  const idle: ProjectDeleteState = { status: "idle", issued: state.issued }
  const stop: ProjectDeleteEffect = { type: "delete.timer.stop", attempt: state.attempt }

  if (event.type === "delete.succeeded")
    return { state: idle, effects: [stop, { type: "finalize.removed", target: state.target }] }

  if (event.type === "delete.failed")
    return { state: idle, effects: [stop, { type: "toast.failed", failure: event.failure }] }

  if (event.type === "delete.timed-out")
    return { state: idle, effects: [stop, { type: "toast.failed", failure: { kind: "timed-out" } }] }

  return { state, effects: NONE }
}

export function isProjectDeleteBusy(state: ProjectDeleteState) {
  return state.status === "confirming" || state.status === "deleting"
}

/** What the dialog for confirmation `attempt` shows. */
export function projectConfirmView(state: ProjectDeleteState, attempt: number) {
  if (state.status !== "confirming" || state.attempt !== attempt)
    return { checking: false, failed: false, blocked: false, canDelete: false, sessions: undefined }

  return {
    checking: state.preflight.status === "checking",
    failed: state.preflight.status === "failed",
    blocked: state.preflight.status === "blocked",
    canDelete: state.preflight.status === "ready",
    sessions: state.preflight.status === "ready" ? state.preflight.sessions : undefined,
  }
}

type Confirming = Extract<ProjectDeleteState, { status: "confirming" }>

function confirming(state: Confirming, event: ProjectDeleteEvent): ProjectDeleteTransition {
  if (state.preflight.status === "checking" && "attempt" in event) {
    const check = state.preflight.checkAttempt

    if (event.type === "inspect.succeeded" && event.attempt === check)
      return {
        state: { ...state, preflight: { status: "ready", sessions: event.sessions } },
        effects: [{ type: "inspect.stop", attempt: check }],
      }

    if ((event.type === "inspect.failed" || event.type === "inspect.timed-out") && event.attempt === check)
      return {
        state: { ...state, preflight: { status: "failed" } },
        effects: [{ type: "inspect.stop", attempt: check }],
      }
  }

  if (!("attempt" in event) || event.attempt !== state.attempt) return { state, effects: NONE }

  if (event.type === "confirm.cancelled")
    return { state: { status: "idle", issued: state.issued }, effects: stopCheck(state) }

  if (event.type === "inspect.retried" && state.preflight.status === "failed") {
    const check = state.issued + 1

    return {
      state: { ...state, issued: check, preflight: { status: "checking", checkAttempt: check } },
      effects: [inspectRun(check, state.target)],
    }
  }

  // The dialog disables Delete until the count is in; the machine holds the same rule for any other caller.
  if (event.type !== "confirm.accepted" || state.preflight.status !== "ready") return { state, effects: NONE }
  const attempt = state.issued + 1

  return {
    state: { status: "deleting", issued: attempt, attempt, target: state.target },
    effects: [{ type: "delete.run", attempt, target: state.target, timeoutMs: PROJECT_DELETE_TIMEOUT_MS }],
  }
}

function stopCheck(state: Confirming): readonly ProjectDeleteEffect[] {
  if (state.preflight.status !== "checking") return NONE

  return [{ type: "inspect.stop", attempt: state.preflight.checkAttempt }]
}

function inspectRun(attempt: number, target: ProjectDeleteTarget): ProjectDeleteEffect {
  return { type: "inspect.run", attempt, target, timeoutMs: PROJECT_INSPECT_TIMEOUT_MS }
}
