import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { threadListV2ListItemsAreEqual, type ThreadListV2ListItem } from "../threads/threadListV2";
import type { HomeProjectScope } from "./homeThreadList";

export type HomeThreadListLayout = "flat" | "grouped";

export const UNGROUPED_PROJECT_SCOPE_KEY = "ungrouped";

export interface HomeProjectHeaderListItem {
  readonly type: "project-header";
  readonly key: string;
  readonly scopeKey: string;
  readonly title: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly representative: EnvironmentProject | null;
  readonly fallbackProjects: ReadonlyArray<EnvironmentProject>;
}

export type HomeThreadListItem = ThreadListV2ListItem | HomeProjectHeaderListItem;

export function isHomeProjectHeaderListItem(
  item: HomeThreadListItem,
): item is HomeProjectHeaderListItem {
  return item.type === "project-header";
}

export function homeThreadListItemsAreEqual(
  previous: HomeThreadListItem,
  item: HomeThreadListItem,
): boolean {
  if (item.type === "project-header") {
    return (
      previous.type === "project-header" &&
      previous.key === item.key &&
      previous.scopeKey === item.scopeKey &&
      previous.title === item.title &&
      previous.count === item.count &&
      previous.expanded === item.expanded &&
      previous.representative === item.representative &&
      (previous.fallbackProjects === item.fallbackProjects ||
        (previous.fallbackProjects.length === item.fallbackProjects.length &&
          previous.fallbackProjects.every(
            (project, index) => project === item.fallbackProjects[index],
          )))
    );
  }
  if (previous.type === "project-header") {
    return false;
  }
  return threadListV2ListItemsAreEqual(previous, item);
}

export function buildHomeThreadListItems(input: {
  readonly layout: HomeThreadListLayout;
  readonly items: ReadonlyArray<ThreadListV2ListItem>;
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly collapsedProjectKeys: ReadonlySet<string>;
  readonly selectedProjectKey: string | null;
  readonly searchQuery: string;
  readonly ungroupedTitle: string;
}): ReadonlyArray<HomeThreadListItem> {
  if (input.layout === "flat") {
    return input.items;
  }

  const { prefix, active, suffix } = splitPinnedAndGroupableItems(input.items);
  const groups = groupItemsByProjectScope(active, input.scopes, input.ungroupedTitle);
  const searching = input.searchQuery.trim().length > 0;
  const hideRedundantHeader =
    input.selectedProjectKey !== null &&
    input.selectedProjectKey !== UNGROUPED_PROJECT_SCOPE_KEY &&
    groups.length === 1 &&
    groups[0]?.scopeKey === input.selectedProjectKey;
  const grouped: HomeThreadListItem[] = [];

  for (const group of groups) {
    const expanded =
      searching || hideRedundantHeader || !input.collapsedProjectKeys.has(group.scopeKey);
    if (!hideRedundantHeader) {
      grouped.push({
        type: "project-header",
        key: `project-header:${group.scopeKey}`,
        scopeKey: group.scopeKey,
        title: group.title,
        count: group.items.length,
        expanded,
        representative: group.representative,
        fallbackProjects: group.fallbackProjects,
      });
    }
    if (expanded) {
      grouped.push(...group.items);
    }
  }

  return withTrailingDividers([...prefix, ...grouped, ...suffix]);
}

function isTrailingShelf(item: ThreadListV2ListItem) {
  return item.type === "v2-snoozed-shelf" || item.type === "v2-settled-shelf";
}

function splitPinnedAndGroupableItems(items: ReadonlyArray<ThreadListV2ListItem>) {
  const prefix: ThreadListV2ListItem[] = [];
  const active: ThreadListV2ListItem[] = [];
  let index = 0;
  while (index < items.length && items[index]?.type === "v2-pending") {
    prefix.push(items[index]!);
    index += 1;
  }

  let working = false;
  for (; index < items.length; index += 1) {
    const item = items[index]!;
    if (isTrailingShelf(item)) break;
    if (item.type === "v2-working-shelf") working = true;
    (working ? prefix : active).push(item);
  }

  return { prefix, active, suffix: items.slice(index) };
}

interface ProjectGroupBucket {
  readonly scopeKey: string;
  readonly title: string;
  readonly representative: EnvironmentProject | null;
  readonly fallbackProjects: ReadonlyArray<EnvironmentProject>;
  readonly items: ThreadListV2ListItem[];
}

function groupItemsByProjectScope(
  items: ReadonlyArray<ThreadListV2ListItem>,
  scopes: ReadonlyArray<HomeProjectScope>,
  ungroupedTitle: string,
): ProjectGroupBucket[] {
  const scopeByProjectRef = new Map<string, HomeProjectScope>();
  for (const scope of scopes) {
    for (const projectRef of scope.projectRefs) {
      scopeByProjectRef.set(
        scopedProjectKey(projectRef.environmentId, projectRef.projectId),
        scope,
      );
    }
  }
  const scratchScope = scopes.find((scope) => scope.representative.isScratch) ?? null;
  const buckets = new Map<string, ProjectGroupBucket>();
  const order: string[] = [];

  const bucketFor = (scope: HomeProjectScope | null): ProjectGroupBucket => {
    const scopeKey = scope?.key ?? UNGROUPED_PROJECT_SCOPE_KEY;
    const existing = buckets.get(scopeKey);
    if (existing) return existing;
    const bucket: ProjectGroupBucket = {
      scopeKey,
      title: scope?.title ?? ungroupedTitle,
      representative: scope?.representative ?? null,
      fallbackProjects: scope?.projects ?? [],
      items: [],
    };
    buckets.set(scopeKey, bucket);
    order.push(scopeKey);
    return bucket;
  };

  for (const item of items) {
    const projectKey = projectKeyForListItem(item);
    const scope =
      (projectKey === null ? null : (scopeByProjectRef.get(projectKey) ?? null)) ?? scratchScope;
    bucketFor(scope).items.push(item);
  }

  return order.map((scopeKey) => buckets.get(scopeKey)!);
}

function projectKeyForListItem(item: ThreadListV2ListItem): string | null {
  if (item.type === "v2-thread") {
    return scopedProjectKey(item.item.thread.environmentId, item.item.thread.projectId);
  }
  if (item.type === "v2-pending") {
    return scopedProjectKey(item.pendingTask.environmentId, item.pendingTask.projectId);
  }
  return null;
}

function withTrailingDividers(items: ReadonlyArray<HomeThreadListItem>): HomeThreadListItem[] {
  return items.map((entry, index) => {
    if (entry.type !== "v2-thread" && entry.type !== "v2-pending") return entry;
    const next = items[index + 1];
    const showTrailingDivider =
      next?.type === "v2-thread" || (next?.type === "v2-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
}

/** Thread and pending rows that sit under a project header, so their repeated project label can be hidden. */
export function homeThreadListHideProjectTitleKeys(
  items: ReadonlyArray<HomeThreadListItem>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  let hiding = false;
  for (const item of items) {
    if (item.type === "project-header") {
      hiding = true;
      continue;
    }
    if (item.type === "v2-working-shelf" || isTrailingShelf(item)) {
      hiding = false;
      continue;
    }
    if (hiding && (item.type === "v2-thread" || item.type === "v2-pending")) {
      keys.add(item.key);
    }
  }
  return keys;
}
