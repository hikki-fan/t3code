import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type {
  RelayAgentActivityAggregateRow,
  RelayAgentActivityAggregateState,
} from "@t3tools/contracts/relay";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { AgentActivityPhase, AgentActivityProps } from "../../widgets/AgentActivity";
import { agentActivityText } from "../../widgets/agentActivityWidgetTimeline";

export const LOCAL_LIVE_ACTIVITY_STALE_AFTER_MS = 10 * 60_000;
export const LOCAL_LIVE_ACTIVITY_DISMISS_AFTER_MS = 90_000;
export const RECENTLY_FINISHED_RETENTION_MS = 2 * 60_000;
export const MAX_LOCAL_AGENT_ACTIVITY_ROWS = 5;

export interface RecentlyFinishedThread {
  readonly phase: "completed" | "failed";
  readonly finishedAt: number;
}

export function threadActivityKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export function classifyLocalThreadPhase(
  thread: EnvironmentThreadShell,
): AgentActivityPhase | null {
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    return null;
  }
  switch (resolveThreadListStatus(thread)) {
    case "approval":
      return "waiting_for_approval";
    case "input":
    case "request":
      return "waiting_for_input";
    case "preparing":
      return "starting";
    case "working":
      return "running";
    default:
      return null;
  }
}

export function updateRecentlyFinishedThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly previousActiveKeys: ReadonlySet<string>;
  readonly previousFinished: ReadonlyMap<string, RecentlyFinishedThread>;
  readonly now: number;
}): {
  readonly activeKeys: Set<string>;
  readonly recentlyFinished: Map<string, RecentlyFinishedThread>;
} {
  const activeKeys = new Set<string>();
  const recentlyFinished = new Map<string, RecentlyFinishedThread>();
  const threadsByKey = new Map<string, EnvironmentThreadShell>();

  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const key = threadActivityKey(String(thread.environmentId), String(thread.id));
    threadsByKey.set(key, thread);
    if (classifyLocalThreadPhase(thread) !== null) {
      activeKeys.add(key);
    }
  }

  for (const [key, entry] of input.previousFinished) {
    if (activeKeys.has(key)) continue;
    if (!threadsByKey.has(key)) continue;
    if (input.now - entry.finishedAt >= RECENTLY_FINISHED_RETENTION_MS) continue;
    recentlyFinished.set(key, entry);
  }

  for (const key of input.previousActiveKeys) {
    if (activeKeys.has(key)) continue;
    const thread = threadsByKey.get(key);
    if (!thread) continue;
    const status = resolveThreadListStatus(thread);
    const runStatus = thread.latestRun?.status;
    if (runStatus === "interrupted" || runStatus === "cancelled") {
      continue;
    }
    const phase =
      status === "failed" || status === "limited" || runStatus === "failed"
        ? "failed"
        : "completed";
    recentlyFinished.set(key, { phase, finishedAt: input.now });
  }

  return { activeKeys, recentlyFinished };
}

function rowPriority(phase: AgentActivityPhase): number {
  if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
  if (phase === "failed") return 1;
  if (phase === "running" || phase === "starting") return 2;
  return 3;
}

function statusLabel(
  phase: Exclude<AgentActivityPhase, "stale">,
  text: ReturnType<typeof agentActivityText>,
  resolve: MessageResolver,
): string {
  switch (phase) {
    case "waiting_for_approval":
      return text.approval;
    case "waiting_for_input":
      return text.input;
    case "starting":
      return resolve(msg("Connecting"));
    case "running":
      return resolve(msg("Working"));
    case "failed":
      return text.failed;
    case "completed":
      return text.done;
  }
}

function resolveUpdatedAtIso(
  thread: EnvironmentThreadShell,
  finishedEntry: RecentlyFinishedThread | undefined,
  now: number,
): string {
  const candidate = thread.latestRun?.completedAt ?? thread.updatedAt;
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    return candidate;
  }
  return new Date(finishedEntry?.finishedAt ?? now).toISOString();
}

export function buildLocalAgentActivityAggregate(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly recentlyFinished: ReadonlyMap<string, RecentlyFinishedThread>;
  readonly now: number;
  readonly resolve?: MessageResolver;
}): {
  readonly aggregate: RelayAgentActivityAggregateState;
  readonly hasRows: boolean;
} {
  const resolve = input.resolve ?? mSource;
  const projectTitles = new Map<string, string>();
  for (const project of input.projects) {
    projectTitles.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const candidateRows: Array<{
    readonly thread: EnvironmentThreadShell;
    readonly phase: Exclude<AgentActivityPhase, "stale">;
    readonly updatedAt: string;
  }> = [];
  let activeCount = 0;

  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const key = threadActivityKey(String(thread.environmentId), String(thread.id));
    const activePhase = classifyLocalThreadPhase(thread);
    if (activePhase !== null && activePhase !== "stale") {
      activeCount += 1;
      candidateRows.push({
        thread,
        phase: activePhase,
        updatedAt: resolveUpdatedAtIso(thread, undefined, input.now),
      });
      continue;
    }
    const finished = input.recentlyFinished.get(key);
    if (finished && input.now - finished.finishedAt < RECENTLY_FINISHED_RETENTION_MS) {
      candidateRows.push({
        thread,
        phase: finished.phase,
        updatedAt: resolveUpdatedAtIso(thread, finished, input.now),
      });
    }
  }

  candidateRows.sort((left, right) => {
    const priorityDiff = rowPriority(left.phase) - rowPriority(right.phase);
    if (priorityDiff !== 0) return priorityDiff;
    const leftMs = Date.parse(left.updatedAt);
    const rightMs = Date.parse(right.updatedAt);
    return (Number.isNaN(rightMs) ? 0 : rightMs) - (Number.isNaN(leftMs) ? 0 : leftMs);
  });

  const text = agentActivityText(Math.max(activeCount, candidateRows.length), resolve);
  const rows: RelayAgentActivityAggregateRow[] = candidateRows
    .slice(0, MAX_LOCAL_AGENT_ACTIVITY_ROWS)
    .map(({ thread, phase, updatedAt }) => {
      const environmentId = String(thread.environmentId);
      const threadId = String(thread.id);
      const projectTitle = projectTitles.get(`${environmentId}:${thread.projectId}`)?.trim() ?? "";
      const threadTitle = thread.title.trim() || "T3 Code";
      return {
        environmentId: thread.environmentId,
        threadId: thread.id,
        projectTitle,
        threadTitle,
        modelTitle: "",
        phase,
        status: statusLabel(phase, text, resolve),
        updatedAt,
        deepLink: `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
      };
    });

  const hasFailed = rows.some((row) => row.phase === "failed");
  const subtitle =
    activeCount > 0
      ? resolve(msg("Agent work in progress"))
      : rows.length > 0
        ? hasFailed
          ? text.workFailed
          : text.workCompleted
        : text.noActiveAgents;

  return {
    aggregate: {
      title: "T3 Code",
      subtitle,
      activeCount,
      updatedAt: new Date(input.now).toISOString(),
      activities: rows,
    },
    hasRows: rows.length > 0,
  };
}

export function buildLocalAgentActivityProps(
  aggregate: RelayAgentActivityAggregateState,
  resolve: MessageResolver = mSource,
): AgentActivityProps {
  return {
    text: agentActivityText(Math.max(aggregate.activeCount, aggregate.activities.length), resolve),
    title: aggregate.title,
    subtitle: aggregate.subtitle,
    activeCount: aggregate.activeCount,
    updatedAt: aggregate.updatedAt,
    activities: aggregate.activities,
  };
}

export function localAgentActivitySignature(
  aggregate: RelayAgentActivityAggregateState,
  locale: string,
): string {
  return JSON.stringify({
    locale,
    title: aggregate.title,
    subtitle: aggregate.subtitle,
    activeCount: aggregate.activeCount,
    activities: aggregate.activities.map((row) => ({
      environmentId: row.environmentId,
      threadId: row.threadId,
      projectTitle: row.projectTitle,
      threadTitle: row.threadTitle,
      phase: row.phase,
      status: row.status,
      deepLink: row.deepLink,
    })),
  });
}
