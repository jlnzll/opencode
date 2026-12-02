import { describe, expect, test } from "bun:test"
import {
  createProjectDeleteState,
  isProjectDeleteBusy,
  projectConfirmView,
  transitionProjectDelete,
  type ProjectDeleteEffect,
  type ProjectDeleteEvent,
  type ProjectDeleteState,
  type ProjectDeleteTarget,
} from "./project-delete-machine"

const alpha: ProjectDeleteTarget = { server: "local", id: "project-a", directory: "/work/alpha", name: "Alpha" }

const beta: ProjectDeleteTarget = { server: "local", id: "project-b", directory: "/work/beta", name: "Beta" }

type Replayed = { state: ProjectDeleteState; effects: ProjectDeleteEffect[] }

function replay(events: ProjectDeleteEvent[], state: ProjectDeleteState = createProjectDeleteState()) {
  const initial: Replayed = { state, effects: [] }

  return events.reduce((current, event) => {
    const next = transitionProjectDelete(current.state, event)

    return { state: next.state, effects: [...current.effects, ...next.effects] }
  }, initial)
}

const types = (effects: readonly ProjectDeleteEffect[]) => effects.map((effect) => effect.type)

// Attempts: the confirmation is 1, its first count 2, and the removal the next one issued.
const confirmed: ProjectDeleteEvent[] = [
  { type: "confirm.opened", target: alpha, open: false },
  { type: "inspect.succeeded", attempt: 2, sessions: 3 },
]

const deleting = replay([...confirmed, { type: "confirm.accepted", attempt: 1 }]).state

describe("project delete", () => {
  test("deletes only after the session count is in", () => {
    const early = replay([
      { type: "confirm.opened", target: alpha, open: false },
      { type: "confirm.accepted", attempt: 1 },
    ])

    expect(early.state.status).toBe("confirming")
    expect(types(early.effects)).toEqual(["open.confirm", "inspect.run"])
    expect(projectConfirmView(early.state, 1)).toMatchObject({ checking: true, canDelete: false })

    const counted = replay(confirmed)

    expect(projectConfirmView(counted.state, 1)).toMatchObject({ checking: false, canDelete: true, sessions: 3 })

    const accepted = replay([{ type: "confirm.accepted", attempt: 1 }], counted.state)

    expect(accepted.state).toMatchObject({ status: "deleting", attempt: 3, target: alpha })
    expect(accepted.effects).toMatchObject([{ type: "delete.run", attempt: 3, target: alpha }])
  })

  test("never deletes a project that is open in a tab", () => {
    const blocked = replay([
      { type: "confirm.opened", target: alpha, open: true },
      { type: "confirm.accepted", attempt: 1 },
    ])

    expect(types(blocked.effects)).toEqual(["open.confirm"])
    expect(projectConfirmView(blocked.state, 1)).toMatchObject({ blocked: true, canDelete: false })
    expect(blocked.state.status).toBe("confirming")
  })

  test("a failed count offers a retry that counts again", () => {
    const failed = replay([
      { type: "confirm.opened", target: alpha, open: false },
      { type: "inspect.timed-out", attempt: 2 },
    ])

    expect(projectConfirmView(failed.state, 1)).toMatchObject({ failed: true, canDelete: false })

    const retried = replay(
      [
        { type: "inspect.retried", attempt: 1 },
        // The first count answers late; only the retry's result counts.
        { type: "inspect.succeeded", attempt: 2, sessions: 9 },
        { type: "inspect.succeeded", attempt: 3, sessions: 4 },
      ],
      failed.state,
    )

    expect(retried.effects).toMatchObject([
      { type: "inspect.run", attempt: 3 },
      { type: "inspect.stop", attempt: 3 },
    ])
    expect(projectConfirmView(retried.state, 1)).toMatchObject({ canDelete: true, sessions: 4 })
  })

  test("a closed confirmation leaves nothing behind for the next one", () => {
    const next = replay([
      { type: "confirm.opened", target: alpha, open: false },
      { type: "confirm.cancelled", attempt: 1 },
      { type: "confirm.opened", target: beta, open: false },
      // Alpha's count and its dialog's close report arrive after Beta's confirmation opened.
      { type: "inspect.succeeded", attempt: 2, sessions: 7 },
      { type: "confirm.cancelled", attempt: 1 },
    ])

    expect(types(next.effects)).toEqual(["open.confirm", "inspect.run", "inspect.stop", "open.confirm", "inspect.run"])
    expect(next.state).toMatchObject({ status: "confirming", attempt: 3, target: beta })
    expect(projectConfirmView(next.state, 3)).toMatchObject({ checking: true, canDelete: false })
  })

  test("the dialog closing after Delete does not cancel the removal", () => {
    const closed = replay([{ type: "confirm.cancelled", attempt: 1 }], deleting)

    expect(closed.state).toBe(deleting)
    expect(closed.effects).toEqual([])
  })

  test("one project is deleted at a time", () => {
    const second = replay([{ type: "confirm.opened", target: beta, open: false }], deleting)

    expect(isProjectDeleteBusy(deleting)).toBe(true)
    expect(second.state).toBe(deleting)
    expect(second.effects).toEqual([])
  })

  test.each([
    [
      "success drops the project from the lists",
      [{ type: "delete.succeeded", attempt: 3, target: alpha }],
      [{ type: "delete.timer.stop" }, { type: "finalize.removed", target: alpha }],
    ],
    [
      "a running session is reported",
      [{ type: "delete.failed", attempt: 3, failure: { kind: "busy" } }],
      [{ type: "delete.timer.stop" }, { type: "toast.failed", failure: { kind: "busy" } }],
    ],
    [
      "a removal that timed out and succeeded later still drops the project",
      [
        { type: "delete.timed-out", attempt: 3 },
        { type: "delete.succeeded", attempt: 3, target: alpha },
      ],
      [
        { type: "delete.timer.stop" },
        { type: "toast.failed", failure: { kind: "timed-out" } },
        { type: "finalize.removed", target: alpha },
      ],
    ],
    [
      "a removal that finishes after its owner is gone still drops the project",
      [{ type: "disposed" }, { type: "delete.succeeded", attempt: 3, target: alpha }],
      [{ type: "delete.timer.stop" }, { type: "finalize.removed", target: alpha }],
    ],
    ["a stale result changes nothing", [{ type: "delete.failed", attempt: 2, failure: { kind: "busy" } }], []],
  ] satisfies [string, ProjectDeleteEvent[], Partial<ProjectDeleteEffect>[]][])("%s", (_, events, effects) => {
    const result = replay(events, deleting)

    expect(result.effects).toMatchObject(effects)
    expect(result.effects).toHaveLength(effects.length)
    expect(isProjectDeleteBusy(result.state)).toBe(effects.length === 0)
  })
})
