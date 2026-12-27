import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  RECENTLY_FINISHED_RETENTION_MS,
  buildLocalAgentActivityAggregate,
  buildLocalAgentActivityProps,
  classifyLocalThreadPhase,
  localAgentActivitySignature,
  threadActivityKey,
  updateRecentlyFinishedThreads,
} from "./localAgentActivity";

const envId = EnvironmentId.make("env-local");
const projectId = ProjectId.make("project-1");

const projects: ReadonlyArray<EnvironmentProject> = [
  {
    environmentId: envId,
    id: projectId,
    title: "t3code",
    workspaceRoot: "/workspace/t3code",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  },
];

describe("localAgentActivity", () => {
  it("projects active threads sorted by urgency, caps rows at 5, and preserves full activeCount", () => {
    const now = Date.parse("2026-12-06T12:00:00.000Z");
    const threads = [
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-run-1"),
        projectId,
        title: "Running Older",
        updatedAt: "2026-12-06T11:50:00.000Z",
        runtime: { status: "running" } as never,
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-approval"),
        projectId,
        title: "Needs Approval",
        hasPendingApprovals: true,
        updatedAt: "2026-12-06T11:55:00.000Z",
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-input"),
        projectId,
        title: "Needs Input",
        hasPendingUserInput: true,
        updatedAt: "2026-12-06T11:58:00.000Z",
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-prep"),
        projectId,
        title: "Preparing Thread",
        updatedAt: "2026-12-06T11:57:00.000Z",
        runtime: { status: "preparing" } as never,
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-run-2"),
        projectId,
        title: "Running Newer",
        updatedAt: "2026-12-06T11:59:00.000Z",
        runtime: { status: "running" } as never,
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-run-3"),
        projectId,
        title: "Running Oldest",
        updatedAt: "2026-12-06T11:40:00.000Z",
        runtime: { status: "running" } as never,
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-archived"),
        projectId,
        title: "Archived Working",
        archivedAt: "2026-12-06T11:59:30.000Z",
        runtime: { status: "running" } as never,
      }),
    ];

    expect(classifyLocalThreadPhase(threads[6]!)).toBeNull();

    const { aggregate, hasRows } = buildLocalAgentActivityAggregate({
      threads,
      projects,
      recentlyFinished: new Map(),
      now,
    });

    expect(hasRows).toBe(true);
    expect(aggregate.activeCount).toBe(6);
    expect(aggregate.activities).toHaveLength(5);
    expect(aggregate.activities.map((row) => [row.threadId, row.phase])).toEqual([
      ["t-input", "waiting_for_input"],
      ["t-approval", "waiting_for_approval"],
      ["t-run-2", "running"],
      ["t-prep", "starting"],
      ["t-run-1", "running"],
    ]);
    expect(aggregate.activities[0]).toMatchObject({
      projectTitle: "t3code",
      deepLink: "/threads/env-local/t-input",
    });

    const props = buildLocalAgentActivityProps(aggregate);
    expect(props.activeCount).toBe(6);
    expect(props.text?.activeAgents["6"]).toBe("6 active agents");
  });

  it("tracks completed and failed transitions until retention expires while ignoring interrupted runs", () => {
    const startMs = Date.parse("2026-12-06T12:00:00.000Z");
    const runningDone = makeThreadShellFixture({
      environmentId: envId,
      id: ThreadId.make("t-done"),
      projectId,
      title: "Completed Thread",
      runtime: { status: "running" } as never,
    });
    const runningFail = makeThreadShellFixture({
      environmentId: envId,
      id: ThreadId.make("t-fail"),
      projectId,
      title: "Failed Thread",
      runtime: { status: "running" } as never,
    });
    const runningCancelled = makeThreadShellFixture({
      environmentId: envId,
      id: ThreadId.make("t-cancel"),
      projectId,
      title: "Cancelled Thread",
      runtime: { status: "running" } as never,
    });

    const step1 = updateRecentlyFinishedThreads({
      threads: [runningDone, runningFail, runningCancelled],
      previousActiveKeys: new Set(),
      previousFinished: new Map(),
      now: startMs,
    });
    expect(step1.activeKeys.size).toBe(3);
    expect(step1.recentlyFinished.size).toBe(0);

    const finishedAt = startMs + 10_000;
    const finishedThreads = [
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-done"),
        projectId,
        title: "Completed Thread",
        runtime: { status: "completed" } as never,
        latestRun: {
          status: "completed",
          completedAt: new Date(finishedAt).toISOString(),
        } as never,
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-fail"),
        projectId,
        title: "Failed Thread",
        runtime: { status: "failed", lastErrorClass: "unknown" } as never,
        latestRun: {
          status: "failed",
          completedAt: new Date(finishedAt).toISOString(),
        } as never,
      }),
      makeThreadShellFixture({
        environmentId: envId,
        id: ThreadId.make("t-cancel"),
        projectId,
        title: "Cancelled Thread",
        runtime: { status: "completed" } as never,
        latestRun: {
          status: "interrupted",
          completedAt: new Date(finishedAt).toISOString(),
        } as never,
      }),
    ];

    const step2 = updateRecentlyFinishedThreads({
      threads: finishedThreads,
      previousActiveKeys: step1.activeKeys,
      previousFinished: step1.recentlyFinished,
      now: finishedAt,
    });
    expect(step2.activeKeys.size).toBe(0);
    expect(step2.recentlyFinished.get(threadActivityKey(envId, "t-done"))?.phase).toBe("completed");
    expect(step2.recentlyFinished.get(threadActivityKey(envId, "t-fail"))?.phase).toBe("failed");
    expect(step2.recentlyFinished.has(threadActivityKey(envId, "t-cancel"))).toBe(false);

    const aggDuringRetention = buildLocalAgentActivityAggregate({
      threads: finishedThreads,
      projects,
      recentlyFinished: step2.recentlyFinished,
      now: finishedAt + 5_000,
    });
    expect(aggDuringRetention.hasRows).toBe(true);
    expect(aggDuringRetention.aggregate.activeCount).toBe(0);
    expect(aggDuringRetention.aggregate.activities.map((row) => row.phase)).toEqual([
      "failed",
      "completed",
    ]);

    const step3 = updateRecentlyFinishedThreads({
      threads: finishedThreads,
      previousActiveKeys: step2.activeKeys,
      previousFinished: step2.recentlyFinished,
      now: finishedAt + RECENTLY_FINISHED_RETENTION_MS,
    });
    expect(step3.recentlyFinished.size).toBe(0);

    const aggAfterExpiry = buildLocalAgentActivityAggregate({
      threads: finishedThreads,
      projects,
      recentlyFinished: step3.recentlyFinished,
      now: finishedAt + RECENTLY_FINISHED_RETENTION_MS,
    });
    expect(aggAfterExpiry.hasRows).toBe(false);
    expect(aggAfterExpiry.aggregate.activities).toEqual([]);
  });

  it("keeps deduplication signature stable when only timestamps change", () => {
    const thread = makeThreadShellFixture({
      environmentId: envId,
      id: ThreadId.make("t-sig"),
      projectId,
      title: "Stable Thread",
      updatedAt: "2026-12-06T12:00:00.000Z",
      runtime: { status: "running" } as never,
    });

    const first = buildLocalAgentActivityAggregate({
      threads: [thread],
      projects,
      recentlyFinished: new Map(),
      now: Date.parse("2026-12-06T12:00:01.000Z"),
    });
    const second = buildLocalAgentActivityAggregate({
      threads: [{ ...thread, updatedAt: "2026-12-06T12:00:30.000Z" }],
      projects,
      recentlyFinished: new Map(),
      now: Date.parse("2026-12-06T12:00:31.000Z"),
    });

    expect(localAgentActivitySignature(first.aggregate, "en")).toBe(
      localAgentActivitySignature(second.aggregate, "en"),
    );
    expect(localAgentActivitySignature(first.aggregate, "en")).not.toBe(
      localAgentActivitySignature(second.aggregate, "zh"),
    );
  });
});
