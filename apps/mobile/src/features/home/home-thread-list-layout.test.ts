import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import type { ThreadListV2ListItem, ThreadListV2ThreadListItem } from "../threads/threadListV2";
import {
  buildHomeThreadListItems,
  homeThreadListHideProjectTitleKeys,
  UNGROUPED_PROJECT_SCOPE_KEY,
  type HomeProjectHeaderListItem,
} from "./home-thread-list-layout";
import { buildHomeProjectScopes, type HomeProjectScope } from "./homeThreadList";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

function threadItem(thread: EnvironmentThreadShell): ThreadListV2ThreadListItem {
  return {
    type: "v2-thread",
    key: `v2-thread:${thread.environmentId}:${thread.id}`,
    item: {
      thread,
      variant: "card",
      snoozed: false,
      pinned: false,
      wokeAt: null,
      isLast: false,
    },
    snoozeWakeLabelText: undefined,
    timeLabel: "now",
    snoozePresetMinute: undefined,
    showTrailingDivider: true,
    hasQueuedMessages: false,
    canMoveUp: false,
    canMoveDown: false,
  };
}

function headers(items: ReadonlyArray<{ readonly type: string }>): HomeProjectHeaderListItem[] {
  return items.filter((item): item is HomeProjectHeaderListItem => item.type === "project-header");
}

function keys(items: ReadonlyArray<{ readonly key: string }>): string[] {
  return items.map((item) => item.key);
}

describe("buildHomeThreadListItems", () => {
  const environmentId = EnvironmentId.make("env");
  const alpha = makeProject({
    environmentId,
    id: ProjectId.make("alpha"),
    title: "Alpha",
  });
  const beta = makeProject({
    environmentId,
    id: ProjectId.make("beta"),
    title: "Beta",
  });
  const alphaThread = makeThread({
    environmentId,
    projectId: alpha.id,
    id: ThreadId.make("thread-alpha"),
    title: "Alpha task",
  });
  const betaThread = makeThread({
    environmentId,
    projectId: beta.id,
    id: ThreadId.make("thread-beta"),
    title: "Beta task",
  });
  const scopes: ReadonlyArray<HomeProjectScope> = buildHomeProjectScopes({
    projects: [alpha, beta],
    environmentId: null,
    projectGroupingMode: "separate",
  });
  const alphaScope = scopes.find((scope) => scope.title === "Alpha")!;
  const betaScope = scopes.find((scope) => scope.title === "Beta")!;
  const flatItems: ThreadListV2ListItem[] = [threadItem(alphaThread), threadItem(betaThread)];

  it("returns the original items in the flat layout", () => {
    expect(
      buildHomeThreadListItems({
        layout: "flat",
        items: flatItems,
        scopes,
        collapsedProjectKeys: new Set([alphaScope.key]),
        selectedProjectKey: null,
        searchQuery: "",
        ungroupedTitle: "No project",
      }),
    ).toBe(flatItems);
  });

  it("groups remaining threads under project headers", () => {
    const items = buildHomeThreadListItems({
      layout: "grouped",
      items: flatItems,
      scopes,
      collapsedProjectKeys: new Set(),
      selectedProjectKey: null,
      searchQuery: "",
      ungroupedTitle: "No project",
    });
    expect(keys(items)).toEqual([
      `project-header:${alphaScope.key}`,
      `v2-thread:${environmentId}:${alphaThread.id}`,
      `project-header:${betaScope.key}`,
      `v2-thread:${environmentId}:${betaThread.id}`,
    ]);
    expect(headers(items).map((header) => ({ title: header.title, count: header.count, expanded: header.expanded }))).toEqual([
      { title: "Alpha", count: 1, expanded: true },
      { title: "Beta", count: 1, expanded: true },
    ]);
    expect([...homeThreadListHideProjectTitleKeys(items)]).toEqual([
      `v2-thread:${environmentId}:${alphaThread.id}`,
      `v2-thread:${environmentId}:${betaThread.id}`,
    ]);
  });

  it("hides threads under a collapsed project but keeps the header and count", () => {
    const items = buildHomeThreadListItems({
      layout: "grouped",
      items: flatItems,
      scopes,
      collapsedProjectKeys: new Set([alphaScope.key]),
      selectedProjectKey: null,
      searchQuery: "",
      ungroupedTitle: "No project",
    });
    expect(keys(items)).toEqual([
      `project-header:${alphaScope.key}`,
      `project-header:${betaScope.key}`,
      `v2-thread:${environmentId}:${betaThread.id}`,
    ]);
    expect(headers(items)[0]).toMatchObject({
      scopeKey: alphaScope.key,
      count: 1,
      expanded: false,
    });
  });

  it("keeps the Working shelf first and does not duplicate those threads under projects", () => {
    const workingThread = makeThread({
      environmentId,
      projectId: alpha.id,
      id: ThreadId.make("thread-working"),
      title: "Working task",
    });
    const items = buildHomeThreadListItems({
      layout: "grouped",
      items: [
        threadItem(betaThread),
        {
          type: "v2-working-shelf",
          key: "v2-working-shelf",
          count: 1,
          expanded: true,
          disabled: false,
        },
        threadItem(workingThread),
        {
          type: "v2-settled-shelf",
          key: "v2-settled-shelf",
          count: 1,
          expanded: true,
          disabled: false,
        },
        threadItem(alphaThread),
      ],
      scopes,
      collapsedProjectKeys: new Set(),
      selectedProjectKey: null,
      searchQuery: "",
      ungroupedTitle: "No project",
    });
    expect(keys(items)).toEqual([
      "v2-working-shelf",
      `v2-thread:${environmentId}:${workingThread.id}`,
      `project-header:${betaScope.key}`,
      `v2-thread:${environmentId}:${betaThread.id}`,
      `project-header:${alphaScope.key}`,
      `v2-thread:${environmentId}:${alphaThread.id}`,
    ]);
  });

  it("omits the redundant header when a single project is already selected", () => {
    const items = buildHomeThreadListItems({
      layout: "grouped",
      items: [threadItem(alphaThread)],
      scopes,
      collapsedProjectKeys: new Set([alphaScope.key]),
      selectedProjectKey: alphaScope.key,
      searchQuery: "",
      ungroupedTitle: "No project",
    });
    expect(keys(items)).toEqual([`v2-thread:${environmentId}:${alphaThread.id}`]);
  });

  it("expands matching groups while searching even if they were collapsed", () => {
    const items = buildHomeThreadListItems({
      layout: "grouped",
      items: flatItems,
      scopes,
      collapsedProjectKeys: new Set([alphaScope.key, betaScope.key]),
      selectedProjectKey: null,
      searchQuery: "task",
      ungroupedTitle: "No project",
    });
    expect(headers(items).every((header) => header.expanded)).toBe(true);
    expect(keys(items)).toContain(`v2-thread:${environmentId}:${alphaThread.id}`);
    expect(keys(items)).toContain(`v2-thread:${environmentId}:${betaThread.id}`);
  });

  it("places orphan threads in a residual group instead of dropping them", () => {
    const orphan = makeThread({
      environmentId,
      projectId: ProjectId.make("missing"),
      id: ThreadId.make("thread-orphan"),
      title: "Orphan",
    });
    const items = buildHomeThreadListItems({
      layout: "grouped",
      items: [threadItem(orphan)],
      scopes,
      collapsedProjectKeys: new Set(),
      selectedProjectKey: null,
      searchQuery: "",
      ungroupedTitle: "No project",
    });
    expect(headers(items)).toMatchObject([
      { scopeKey: UNGROUPED_PROJECT_SCOPE_KEY, title: "No project", count: 1, expanded: true },
    ]);
    expect(keys(items)).toContain(`v2-thread:${environmentId}:${orphan.id}`);
  });
});
