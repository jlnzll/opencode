import { Show, createSignal, onCleanup, untrack } from "solid-js"
import { isConflictError } from "@opencode/client/promise"
import { useQueryClient } from "@tanstack/solid-query"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { displayName } from "@opencode/ui/project-avatar"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { listAllSessions } from "@/session/list"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import type { LocalProject } from "@/shell/state/layout"
import { tabProjectDirectory } from "@/shell/tabs/project-sessions"
import { tabKey, useTabs } from "@/shell/tabs/tabs"
import { pathKey } from "@/workspaces/path-key"
import {
  createProjectDeleteState,
  isProjectDeleteBusy,
  projectConfirmView,
  transitionProjectDelete,
  type ProjectDeleteEffect,
  type ProjectDeleteEvent,
  type ProjectDeleteFailure,
  type ProjectDeleteTarget,
} from "./project-delete-machine"

/** Deletes a project from the server after a confirmation that shows its folder and how many sessions go with it. */
export function createProjectDelete(options?: { onRemoved?: (target: ProjectDeleteTarget) => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const global = useGlobal()
  const tabs = useTabs()
  const queryClient = useQueryClient()

  const [state, setState] = createSignal(createProjectDeleteState())
  const checks = new Map<number, { controller: AbortController; timer: ReturnType<typeof setTimeout> }>()
  const deleteTimers = new Map<number, ReturnType<typeof setTimeout>>()

  const context = (target: ProjectDeleteTarget) =>
    untrack(() => global.serverCtx(ServerConnection.Key.make(target.server)))

  const dispatch = (event: ProjectDeleteEvent) => {
    const previous = untrack(state)
    const next = transitionProjectDelete(previous, event)

    if (next.state !== previous) setState(next.state)
    next.effects.forEach(run)
  }

  const count = async (target: ProjectDeleteTarget, signal: AbortSignal) => {
    const ctx = context(target)

    if (!ctx) throw new Error(language.t("common.requestFailed"))

    return (await listAllSessions(ctx.sdk.api.session, { project: target.id, parentID: null }, { signal })).length
  }

  const remove = async (target: ProjectDeleteTarget) => {
    const ctx = context(target)

    if (!ctx) throw new Error(language.t("common.requestFailed"))
    await ctx.sdk.api.project.remove({ projectID: target.id })
  }

  const failureMessage = (failure: ProjectDeleteFailure) => {
    if (failure.kind === "busy") return language.t("project.delete.failed.busy")

    if (failure.kind === "failed") return failure.message ?? language.t("common.requestFailed")

    return language.t("common.requestFailed")
  }

  const run = (effect: ProjectDeleteEffect) => {
    if (effect.type === "open.confirm") {
      const attempt = effect.attempt

      void dialog.push(
        () => (
          <DialogDeleteProject
            target={effect.target}
            view={projectConfirmView(state(), attempt)}
            onRetry={() => dispatch({ type: "inspect.retried", attempt })}
            onDelete={() => dispatch({ type: "confirm.accepted", attempt })}
          />
        ),
        // A closing dialog reports this after its exit animation, which the attempt makes harmless for the next one.
        () => dispatch({ type: "confirm.cancelled", attempt }),
      )

      return
    }

    if (effect.type === "inspect.run") {
      const attempt = effect.attempt
      const controller = new AbortController()
      checks.set(attempt, {
        controller,
        timer: setTimeout(() => dispatch({ type: "inspect.timed-out", attempt }), effect.timeoutMs),
      })
      void count(effect.target, controller.signal).then(
        (sessions) => dispatch({ type: "inspect.succeeded", attempt, sessions }),
        () => dispatch({ type: "inspect.failed", attempt }),
      )

      return
    }

    if (effect.type === "inspect.stop") {
      const check = checks.get(effect.attempt)
      checks.delete(effect.attempt)
      clearTimeout(check?.timer)
      check?.controller.abort()

      return
    }

    if (effect.type === "delete.run") {
      const attempt = effect.attempt
      const target = effect.target
      deleteTimers.set(
        attempt,
        setTimeout(() => dispatch({ type: "delete.timed-out", attempt }), effect.timeoutMs),
      )
      void remove(target).then(
        () => dispatch({ type: "delete.succeeded", attempt, target }),
        (cause: unknown) =>
          dispatch({
            type: "delete.failed",
            attempt,
            failure: isConflictError(cause)
              ? { kind: "busy" }
              : { kind: "failed", message: errorMessage(cause, language.t("common.requestFailed")) },
          }),
      )

      return
    }

    if (effect.type === "delete.timer.stop") {
      clearTimeout(deleteTimers.get(effect.attempt))
      deleteTimers.delete(effect.attempt)

      return
    }

    if (effect.type === "toast.failed")
      return showToast({
        variant: "error",
        title: language.t("project.delete.failed.title"),
        description: failureMessage(effect.failure),
      })

    const target = effect.target
    const ctx = context(target)

    // Before the project leaves the list, so a page that shows it can move away while it is still mounted.
    options?.onRemoved?.(target)
    // The server announces the removal too; this keeps the lists right when that event is late or missed.
    ctx?.projects.hide({ worktree: target.directory })
    ctx?.sync.project.remove(target.id)
    void queryClient.invalidateQueries({ queryKey: ["home-sessions"] })

    if (ctx) void queryClient.invalidateQueries({ queryKey: [ctx.sdk.scope, "settings-workspace-project-metadata"] })
  }

  onCleanup(() => dispatch({ type: "disposed" }))

  return {
    busy: () => isProjectDeleteBusy(state()),
    /** Whether the project can be deleted at all: the server keeps one shared project for folders it cannot tell apart. */
    available: (project: LocalProject) => !!project.id && project.id !== "global",
    request(conn: ServerConnection.Any, project: LocalProject) {
      if (!project.id || project.id === "global") return
      const server = ServerConnection.key(conn)
      const ctx = global.serverCtx(server)
      const key = pathKey(project.worktree)

      dispatch({
        type: "confirm.opened",
        target: { server, id: project.id, directory: project.worktree, name: displayName(project) },
        open: tabs.store.some((tab) => {
          if (tab.server !== server) return false
          const directory = tabProjectDirectory(ctx, tab, tabs.info[tabKey(tab)]?.directory)

          return directory !== undefined && pathKey(directory) === key
        }),
      })
    },
  }
}

function DialogDeleteProject(props: {
  target: ProjectDeleteTarget
  view: ReturnType<typeof projectConfirmView>
  onRetry: () => void
  onDelete: () => void
}) {
  const dialog = useDialog()
  const language = useLanguage()

  const status = () => {
    if (props.view.blocked) return language.t("project.delete.blocked.open")

    if (props.view.failed) return language.t("project.delete.error")

    if (props.view.sessions === undefined) return undefined

    return language.plural("project.delete.sessions", props.view.sessions)
  }

  const remove = () => {
    props.onDelete()
    dialog.close()
  }

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("project.delete.confirm", { name: props.target.name })}
          description={
            <div class="flex flex-col gap-2">
              <div class="flex flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-faint">
                  {language.t(props.view.checking ? "project.delete.checking" : "workspace.delete.location")}
                </span>
                <code class="block w-fit max-w-full rounded-[4px] bg-[color-mix(in_oklch,var(--v2-text-text-base)_8%,transparent)] px-1 py-0.5 font-mono text-xs font-medium leading-4 text-v2-text-text-base break-all">
                  {props.target.directory}
                </code>
              </div>
              <div>{language.t("project.delete.warning")}</div>
              <Show when={status()} keyed>
                {(text) => <div>{text}</div>}
              </Show>
            </div>
          }
        />
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="neutral" autofocus onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Show when={props.view.failed}>
          <Button type="button" variant="neutral" onClick={() => props.onRetry()}>
            {language.t("common.retry")}
          </Button>
        </Show>
        <Button type="button" variant="danger" disabled={!props.view.canDelete} onClick={remove}>
          {language.t("project.delete.button")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
