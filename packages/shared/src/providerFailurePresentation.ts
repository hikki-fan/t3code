import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageLimits,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { windowsForSelectedModel } from "./composerQuota.ts";
import {
  buildExplicitProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
} from "./model.ts";
import { latestExecutedRun, latestRootProviderFailureItem } from "./orchestrationV2ThreadError.ts";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
  exhaustedUsageWindow,
} from "./usageLimits.ts";

const nanosecondsPerUnit = {
  h: 3_600_000_000_000n,
  m: 60_000_000_000n,
  s: 1_000_000_000n,
  ms: 1_000_000n,
  us: 1_000n,
  µs: 1_000n,
  μs: 1_000n,
  ns: 1n,
};
const durationScale = 10n ** 128n;
const maxDuration = 8760n * nanosecondsPerUnit.h * durationScale;
const scaledMillisecond = nanosecondsPerUnit.ms * durationScale;

function parseGoDurationMs(raw: string): number | null {
  if (raw.length === 0 || raw.length > 128) return null;
  const token = /(?:(\d+)(?:\.(\d*))?|\.(\d+))(ms|us|µs|μs|ns|h|m|s)/y;
  let duration = 0n;
  let pos = 0;
  while (pos < raw.length) {
    const part = token.exec(raw);
    if (!part) return null;
    const fraction = part[2] ?? part[3] ?? "";
    const unit = nanosecondsPerUnit[part[4] as keyof typeof nanosecondsPerUnit];
    duration += BigInt((part[1] ?? "0") + fraction) * unit * 10n ** BigInt(128 - fraction.length);
    if (duration > maxDuration) return null;
    pos = token.lastIndex;
  }
  return Number((duration + scaledMillisecond - 1n) / scaledMillisecond);
}

type DisplayKind =
  | "individual_quota"
  | "usage_limit"
  | "third_party_quota"
  | "rate_limited"
  | "auth_expired"
  | "validation_required"
  | "provider_error";

type FailureScope = "instance" | "model" | "unknown";

export type ProviderFailurePresentation = {
  readonly kind: DisplayKind;
  readonly scope: FailureScope;
  readonly runId: OrchestrationV2Run["id"];
  readonly instanceId: ProviderInstanceId;
  readonly instanceName: string | null;
  readonly model: string;
  readonly serverClass: string | null;
  readonly observedAtMs: number;
  readonly resetAtMs: number | null;
  readonly resetSource: "failure" | "duration" | null;
  readonly reportedDurationMs: number | null;
  readonly notification: string | null;
  readonly errorMessage: string | null;
};

export type ObservedProviderFailure = {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly scope: Exclude<FailureScope, "unknown">;
  readonly model: string;
  readonly runId: OrchestrationV2Run["id"];
  readonly reason: DisplayKind;
  readonly observedAtMs: number;
  readonly estimatedResetAtMs: number | null;
  readonly reportedDurationMs: number | null;
};

function timestamp(value: string | null | undefined): number | null {
  const match = value?.match(
    /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
  );
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lastDay = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (year === 0 || lastDay === undefined || day < 1 || day > lastDay) return null;
  const parsed = Date.parse(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

function sanitizeSummary(text: string): string {
  return text
    .replace(/(https?:\/\/)(?:[^\s/@]+)@/gi, "$1")
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, "$1")
    .replace(/\bBearer[ \t]+[\w.+/=-]+/gi, "Bearer [REDACTED]")
    .replace(
      /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,
      "$1[REDACTED]",
    )
    .slice(0, 4096);
}

type LegacyFailureFields = {
  readonly class?: string;
  readonly kind?: string;
  readonly code?: string | null;
  readonly status?: unknown;
  readonly statusCode?: unknown;
  readonly httpStatus?: unknown;
  readonly retryDelayMs?: unknown;
  readonly retryAfterSeconds?: unknown;
};

function explicitKind(failure: LegacyFailureFields | null, message: string): DisplayKind {
  const code = failure?.code?.trim().toUpperCase().replaceAll("-", "_") ?? "";
  const classification = failure?.class?.trim().toLowerCase();
  if (code === "VALIDATION_REQUIRED") return "validation_required";
  if (
    classification === "auth_expired" ||
    ["AUTH_EXPIRED", "LOGIN_EXPIRED", "UNAUTHENTICATED", "TOKEN_EXPIRED"].includes(code)
  )
    return "auth_expired";
  if (
    code === "THIRD_PARTY_QUOTA" ||
    code === "THIRD_PARTY_QUOTA_EXHAUSTED" ||
    /\b(?:third[- ]party (?:model |provider )?quota (?:is )?(?:exhausted|depleted|reached)|quota (?:exhausted|depleted) for (?:a |the )?third[- ]party (?:model|provider))\b/i.test(
      message,
    )
  )
    return "third_party_quota";
  if (
    classification === "usage_limit" ||
    failure?.kind?.trim().toLowerCase() === "usage_limit" ||
    [
      "USAGE_LIMIT",
      "QUOTA_EXHAUSTED",
      "USAGE_LIMIT_REACHED",
      "CHATGPT_USAGE_LIMIT",
      "CHATGPT_USAGE_LIMIT_REACHED",
      CHATGPT_USAGE_LIMIT_CODE.toUpperCase(),
      CHATGPT_WORKSPACE_USAGE_LIMIT_CODE.toUpperCase(),
    ].includes(code)
  )
    return "usage_limit";
  if (
    classification === "rate_limited" ||
    ["RESOURCE_EXHAUSTED", "RATE_LIMITED", "TOO_MANY_REQUESTS", "429", "HTTP_429"].includes(code) ||
    [failure?.status, failure?.statusCode, failure?.httpStatus].some(
      (status) => status === 429 || status === "429",
    ) ||
    /\b(?:HTTP(?:\/[\d.]+)?(?:\s+(?:status|error|code))?|status(?:\s+code)?|error(?:\s+code)?)[\s:=]+429\b|^429\s+Too Many Requests\b/i.test(
      message,
    )
  )
    return "rate_limited";
  return /\b(?:login|session|authentication|credentials?) (?:has |have |is )?expired\b/i.test(
    message,
  )
    ? "auth_expired"
    : "provider_error";
}

function reportedRetryMs(failure: LegacyFailureFields | undefined, message: string): number | null {
  const limitMs = Number(maxDuration / scaledMillisecond);
  const delay = failure?.retryDelayMs;
  if (typeof delay === "number" && Number.isInteger(delay) && delay >= 0 && delay <= limitMs)
    return delay;
  const seconds = failure?.retryAfterSeconds;
  if (
    typeof seconds === "number" &&
    Number.isInteger(seconds) &&
    seconds >= 0 &&
    seconds <= limitMs / 1000
  )
    return seconds * 1000;
  const raw = /\b(?:retryDelay[\s:=]+|retry (?:after|in)\s+|Resets in\s+)([^\s,;\])}]+)/i.exec(
    message,
  )?.[1];
  return raw === undefined ? null : parseGoDurationMs(raw.replace(/[.!?。！？]+$/u, ""));
}

function notificationKind(text: string) {
  const normalized = text
    .trim()
    .replace(/^⚠\uFE0F?\s*/u, "")
    .replace(/[.!?。！？…]+$/u, "")
    .trimEnd();
  const individual =
    /^Individual quota reached\.[ \t\r\n]+(?:Please upgrade your subscription to increase your limits\.[ \t\r\n]+)?Resets in[ \t]+(\S+)$/i.exec(
      normalized,
    );
  if (individual) {
    const reportedDurationMs = parseGoDurationMs(individual[1] ?? "");
    return reportedDurationMs === null
      ? null
      : { kind: "individual_quota" as const, reportedDurationMs };
  }
  const match =
    /^(Third[- ]party (?:model )?quota (?:reached|exhausted)|HTTP 429(?: Too Many Requests)?|429 Too Many Requests|RESOURCE_EXHAUSTED|Login (?:has )?expired|VALIDATION_REQUIRED)(?:\.\s+Resets in (\S+))?$/i.exec(
      normalized,
    );
  if (!match) return null;
  const reason = match[1] ?? "";
  const reportedDurationMs = match[2] === undefined ? null : parseGoDurationMs(match[2]);
  if (match[2] !== undefined && reportedDurationMs === null) return null;
  return { kind: explicitKind({ code: reason }, reason), reportedDurationMs };
}

function conflictingId(left: string | null | undefined, right: string | null | undefined) {
  return Boolean(left && right && left !== right);
}

export function deriveThreadFailurePresentation(input: {
  readonly runs: readonly OrchestrationV2Run[];
  readonly turnItems: readonly OrchestrationV2TurnItem[];
  readonly sessionError?: string | null;
  readonly providerInstances?: readonly Pick<ServerProvider, "instanceId" | "displayName">[];
}): ProviderFailurePresentation | null {
  const run = latestExecutedRun(input.runs);
  if (run?.status !== "failed") return null;
  const error = latestRootProviderFailureItem(
    run,
    input.turnItems.filter((item) => item.threadId === run.threadId),
  );
  if (!error && !input.sessionError) return null;
  const failure = error?.failure;
  const errorMessage = failure?.message ?? input.sessionError ?? null;
  let kind = error ? explicitKind(failure ?? null, errorMessage ?? "") : "provider_error";
  let reportedDurationMs = null;
  let notification = null;
  if (
    kind === "provider_error" &&
    error &&
    (!failure || failure.class === "provider_error" || failure.class === "unknown")
  ) {
    let floor = -1;
    for (const item of input.turnItems) {
      if (
        item.type === "error" &&
        item.status === "failed" &&
        item.threadId === run.threadId &&
        item.runId === run.id &&
        item.nodeId === run.rootNodeId &&
        item.ordinal < error.ordinal
      )
        floor = Math.max(floor, item.ordinal);
    }
    let nearest: OrchestrationV2TurnItem | undefined;
    let notice: ReturnType<typeof notificationKind> = null;
    for (const item of input.turnItems) {
      if (
        item.type !== "assistant_message" ||
        item.threadId !== run.threadId ||
        item.runId !== run.id ||
        item.nodeId === run.rootNodeId ||
        item.parentItemId != null ||
        item.status !== "completed" ||
        item.ordinal <= floor ||
        item.ordinal >= error.ordinal ||
        conflictingId(item.providerTurnId, error.providerTurnId) ||
        conflictingId(item.providerThreadId, error.providerThreadId) ||
        (nearest &&
          (item.ordinal < nearest.ordinal ||
            (item.ordinal === nearest.ordinal && item.id <= nearest.id)))
      )
        continue;
      const candidate = notificationKind(item.text);
      if (candidate) {
        nearest = item;
        notice = candidate;
        notification = sanitizeSummary(item.text.trim());
      }
    }
    if (notice) {
      kind = notice.kind;
      reportedDurationMs = notice.reportedDurationMs;
    }
  }
  const completedAt = run.completedAt === null ? null : DateTime.toEpochMillis(run.completedAt);
  const observedAtMs = completedAt ?? DateTime.toEpochMillis(error?.updatedAt ?? run.requestedAt);
  const scope =
    kind === "individual_quota" || kind === "usage_limit"
      ? "instance"
      : kind === "third_party_quota" || kind === "rate_limited"
        ? "model"
        : "unknown";
  const failureReset = scope === "unknown" ? null : timestamp(failure?.resetAt);
  if (scope !== "unknown" && failureReset === null && reportedDurationMs === null) {
    reportedDurationMs = reportedRetryMs(failure, errorMessage ?? "");
  }
  const durationReset =
    scope !== "unknown" && completedAt !== null && reportedDurationMs !== null
      ? completedAt + reportedDurationMs
      : null;
  return {
    kind,
    scope,
    runId: run.id,
    instanceId: run.providerInstanceId,
    instanceName:
      input.providerInstances?.find(({ instanceId }) => instanceId === run.providerInstanceId)
        ?.displayName ?? null,
    model: run.modelSelection.model,
    serverClass: failure?.class ?? null,
    observedAtMs,
    resetAtMs: failureReset ?? durationReset,
    resetSource: failureReset !== null ? "failure" : durationReset !== null ? "duration" : null,
    reportedDurationMs: scope === "unknown" ? null : reportedDurationMs,
    notification,
    errorMessage: errorMessage === null ? null : sanitizeSummary(errorMessage),
  };
}

export type InstanceCooldownPresentation =
  | { readonly phase: "clear" | "disabled" }
  | {
      readonly phase: "cooldown";
      readonly reason: DisplayKind | "usage_snapshot";
      readonly observedAtMs: number | null;
      readonly resetAtMs: number | null;
      readonly reportedDurationMs: number | null;
    };

export function deriveInstanceCooldownState(input: {
  readonly environmentId: EnvironmentId;
  readonly modelSelection: ModelSelection;
  readonly providerInstance: ServerProvider | undefined;
  readonly usageSnapshot?: ServerProviderUsageLimits | undefined;
  readonly observedFailures?: readonly ObservedProviderFailure[] | undefined;
  readonly nowMs: number;
}): InstanceCooldownPresentation {
  const provider = input.providerInstance;
  if (provider?.enabled === false || provider?.status === "disabled") return { phase: "disabled" };
  const snapshot = input.usageSnapshot ?? provider?.usageLimits;
  const ready =
    snapshot && !snapshot.unavailable && !snapshot.needsUsageAccess ? snapshot : undefined;
  const checkedAt = timestamp(ready?.checkedAt);
  const model = input.modelSelection.model;
  const windows = windowsForSelectedModel(provider?.driver ?? "", model, ready?.windows ?? []);
  const modelKey = model.trim().toLowerCase();
  const applicableWindows =
    provider?.driver === "cursor"
      ? (ready?.windows ?? []).filter((window) => {
          const selected = windows.includes(window);
          const apiFallback =
            /^(auto|default|grok|composer)/.test(modelKey) &&
            window.id === "apiPercentUsed" &&
            (!window.modelIds || window.modelIds.some((id) => id.toLowerCase() === modelKey)) &&
            (!window.providerIds ||
              window.providerIds.some((id) => id.toLowerCase() === modelKey.split("/")[0]));
          return selected || apiFallback;
        })
      : windows;
  const exhausted = applicableWindows.filter(
    (window) => window.usedPercent >= 100 && (timestamp(window.resetsAt) ?? Infinity) > input.nowMs,
  );
  const limits =
    provider && ready
      ? {
          ...provider,
          usageLimits: {
            ...ready,
            windows: applicableWindows.map((window) => ({
              ...window,
              ...(window.modelIds
                ? { modelIds: window.modelIds.map((id) => id.toLowerCase()) }
                : {}),
              ...(window.providerIds
                ? { providerIds: window.providerIds.map((id) => id.toLowerCase()) }
                : {}),
            })),
          },
        }
      : undefined;
  const blocked = exhaustedUsageWindow(limits, input.nowMs, modelKey) !== undefined;
  const hasPlanWindows =
    provider?.driver === "codex" &&
    windows.some(({ id }) => id === "primary" || id === "secondary");
  let resets = blocked
    ? exhausted
        .filter(({ id }) => !hasPlanWindows || id !== "individual")
        .map((window) => timestamp(window.resetsAt))
    : [];
  // Cursor's Auto models fall back to the API pool. Either window reopening makes them usable.
  if (blocked && provider?.driver === "cursor" && /^(auto|default|grok|composer)/.test(modelKey)) {
    const known = resets.filter((reset) => reset !== null);
    resets = [known.length === 0 ? null : Math.min(...known)];
  }
  const globalWindows = windowsForSelectedModel(provider?.driver ?? "", null, ready?.windows ?? []);
  const failures = (input.observedFailures ?? []).filter((entry) => {
    if (
      entry.environmentId !== input.environmentId ||
      entry.instanceId !== input.modelSelection.instanceId
    )
      return false;
    if (entry.scope === "model" && entry.model.toLowerCase() !== model.toLowerCase()) return false;
    if (entry.estimatedResetAtMs !== null && entry.estimatedResetAtMs <= input.nowMs) return false;
    if (entry.reason === "rate_limited" && entry.estimatedResetAtMs === null) return false;
    const covering = entry.scope === "instance" ? globalWindows : windows;
    return !(
      checkedAt !== null &&
      checkedAt >= entry.observedAtMs &&
      covering.length > 0 &&
      covering.every((window) => window.usedPercent < 100)
    );
  });
  const latest = failures.reduce<ObservedProviderFailure | undefined>(
    (current, entry) => (!current || entry.observedAtMs > current.observedAtMs ? entry : current),
    undefined,
  );
  if (!latest && resets.length === 0) return { phase: "clear" };
  for (const failure of failures) resets.push(failure.estimatedResetAtMs);
  return {
    phase: "cooldown",
    reason: latest?.reason ?? "usage_snapshot",
    observedAtMs: latest?.observedAtMs ?? checkedAt,
    resetAtMs: resets.some((reset) => reset === null)
      ? null
      : Math.max(...resets.map((reset) => reset ?? 0)),
    reportedDurationMs: latest?.reportedDurationMs ?? null,
  };
}

export type ExplicitSwitchCandidate = {
  readonly selection: ModelSelection;
  readonly instanceName: string;
  readonly modelName: string;
};

const lexical = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export function rankExplicitSwitchCandidates(input: {
  readonly environmentId: EnvironmentId;
  readonly options: readonly { readonly selection: ModelSelection; readonly label: string }[];
  readonly currentSelection: ModelSelection;
  readonly providers: readonly ServerProvider[];
  readonly observedFailures?: readonly ObservedProviderFailure[];
  readonly canSwitchProvider: boolean;
  readonly allowModelChange: boolean;
  readonly nowMs: number;
}): readonly ExplicitSwitchCandidate[] {
  if (!input.canSwitchProvider || !input.allowModelChange) return [];
  const candidates = input.options.flatMap(({ selection, label }) => {
    const provider = input.providers.find((entry) => entry.instanceId === selection.instanceId);
    const model = provider?.models.find((entry) => entry.slug === selection.model);
    if (
      selection.instanceId === input.currentSelection.instanceId ||
      !provider?.enabled ||
      !provider.installed ||
      provider.status === "error" ||
      provider.status === "disabled" ||
      provider.availability === "unavailable" ||
      provider.modelsRetained === true ||
      (provider.availability === undefined && provider.status !== "ready") ||
      provider.auth.status !== "authenticated" ||
      provider.supportsTextGeneration === false ||
      model?.supportsTextGeneration === false ||
      (model?.subProvider !== undefined &&
        provider.subProviders?.some(
          (entry) => entry.name === model.subProvider && entry.unavailableReason !== undefined,
        )) ||
      deriveInstanceCooldownState({
        environmentId: input.environmentId,
        modelSelection: selection,
        providerInstance: provider,
        observedFailures: input.observedFailures,
        nowMs: input.nowMs,
      }).phase !== "clear"
    )
      return [];
    const options = model?.capabilities
      ? buildExplicitProviderOptionSelectionsFromDescriptors(
          getProviderOptionDescriptors({ caps: model.capabilities, selections: selection.options }),
          selection.options,
        )
      : undefined;
    return [
      {
        selection: {
          instanceId: selection.instanceId,
          model: selection.model,
          ...(options ? { options } : {}),
        },
        instanceName: provider.displayName ?? provider.instanceId,
        modelName: label,
        healthy: provider.status === "ready",
        sameModel: selection.model.toLowerCase() === input.currentSelection.model.toLowerCase(),
      },
    ];
  });
  return candidates.sort(
    (left, right) =>
      Number(right.healthy) - Number(left.healthy) ||
      Number(right.sameModel) - Number(left.sameModel) ||
      lexical(left.instanceName, right.instanceName) ||
      lexical(left.selection.instanceId, right.selection.instanceId) ||
      lexical(left.selection.model, right.selection.model),
  );
}
