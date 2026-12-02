import { createSignal, onCleanup, untrack, type Component } from "solid-js"
import { isConflictError, type ProjectModeInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Select } from "@opencode/ui/select"
import { useLanguage } from "@/runtime/i18n/language"
import { useServer } from "@/runtime/server/current"
import { createOptimisticSetting } from "@/settings/general/controllers"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import {
  createProjectMigrateState,
  isProjectMigrateBusy,
  isProjectMigrateRunning,
  transitionProjectMigrate,
  type ProjectMigrateEffect,
  type ProjectMigrateEvent,
} from "./project-migrate-machine"

type Mode = ProjectModeInfo["mode"]

const modes: Mode[] = ["git", "directory"]

/** How a server's folders find their project, and the explicit step that moves existing sessions along. */
export const ProjectModeSettings: Component = () => {
  const language = useLanguage()
  const dialog = useDialog()
  // The server provider mounts this again for a new controller.
  const context = useServer().ctx

  // The mode decides which project every loaded folder, tab and session belongs to, so nothing loaded stays valid.
  const reload = () => window.location.reload()

  const mode = createOptimisticSetting<Mode, ProjectModeInfo["source"] | undefined, typeof context>({
    source: () => context,
    initial: "git",
    initialMeta: undefined,
    load: async (source) => {
      const info = await source.sdk.api.experimental.project.mode()

      return { value: info.mode, meta: info.source }
    },
    write: async (value, source) => {
      await source.sdk.api.experimental.project.setMode({ mode: value })
      reload()
    },
    onError: (failure) =>
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description:
          failure.kind === "timeout"
            ? language.t("home.sessions.load.timeout")
            : failure.message || language.t("common.requestFailed"),
      }),
  })

  const [state, setState] = createSignal(createProjectMigrateState())
  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  const dispatch = (event: ProjectMigrateEvent) => {
    const previous = untrack(state)
    const next = transitionProjectMigrate(previous, event)

    if (next.state !== previous) setState(next.state)
    next.effects.forEach(run)
  }

  const run = (effect: ProjectMigrateEffect) => {
    if (effect.type === "open.confirm") {
      const attempt = effect.attempt

      void dialog.push(
        () => <DialogMigrateSessions onAccept={() => dispatch({ type: "confirm.accepted", attempt })} />,
        // A closing dialog reports this after its exit animation; an accepted confirmation no longer holds the attempt.
        () => dispatch({ type: "confirm.cancelled", attempt }),
      )

      return
    }

    if (effect.type === "run") {
      const attempt = effect.attempt
      timers.set(
        attempt,
        setTimeout(() => dispatch({ type: "timed-out", attempt }), effect.timeoutMs),
      )
      void context.sdk.api.experimental.project.migrate().then(
        () => dispatch({ type: "succeeded", attempt }),
        (cause: unknown) =>
          dispatch({
            type: "failed",
            attempt,
            failure: isConflictError(cause)
              ? { kind: "busy" }
              : { kind: "failed", message: errorMessage(cause, language.t("common.requestFailed")) },
          }),
      )

      return
    }

    if (effect.type === "timer.stop") {
      clearTimeout(timers.get(effect.attempt))
      timers.delete(effect.attempt)

      return
    }

    if (effect.type === "reload") return reload()

    showToast({
      variant: "error",
      title: language.t("settings.projects.migrate.failed.title"),
      description:
        effect.failure.kind === "busy"
          ? language.t("settings.projects.migrate.failed.busy")
          : ((effect.failure.kind === "failed" ? effect.failure.message : undefined) ??
            language.t("common.requestFailed")),
    })
  }

  onCleanup(() => dispatch({ type: "disposed" }))

  return (
    <SettingsList>
      <SettingsRow
        title={language.t("settings.projects.mode.title")}
        description={language.t(
          mode.meta() === "env" ? "settings.projects.mode.env" : "settings.projects.mode.description",
        )}
      >
        <Select
          data-action="settings-project-mode"
          options={modes}
          current={mode.value()}
          disabled={mode.meta() === undefined || mode.meta() === "env"}
          label={(option) => language.t(`settings.projects.mode.${option}`)}
          placement="bottom-end"
          gutter={6}
          onSelect={(option) => option && option !== mode.value() && mode.select(option)}
        />
      </SettingsRow>
      <SettingsRow
        title={language.t("settings.projects.migrate.title")}
        description={language.t("settings.projects.migrate.description")}
      >
        <Button
          data-action="settings-project-migrate"
          variant="neutral"
          disabled={isProjectMigrateBusy(state())}
          aria-busy={isProjectMigrateRunning(state()) || undefined}
          onClick={() => dispatch({ type: "requested" })}
        >
          {language.t("settings.projects.migrate.button")}
        </Button>
      </SettingsRow>
    </SettingsList>
  )
}

function DialogMigrateSessions(props: { onAccept: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()

  const accept = () => {
    props.onAccept()
    dialog.close()
  }

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("settings.projects.migrate.confirm.title")}
          description={language.t("settings.projects.migrate.confirm.description")}
        />
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="neutral" autofocus onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button type="button" variant="contrast" onClick={accept}>
          {language.t("settings.projects.migrate.button")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
