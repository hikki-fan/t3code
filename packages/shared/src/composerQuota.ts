import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";

import {
  collectLimitPools,
  effectiveUsageWindowsForAccount,
  instanceHubs,
  remainingPercent,
  type LimitAccount,
  type LimitPoolMember,
} from "./usageLimits.ts";

export type ComposerQuotaReason = "unrouted" | "unconfirmed" | "unsupported" | "none";

export type ComposerQuotaSource = "native" | "magpie";

export type CompactQuotaPeriod =
  | { readonly kind: "hours"; readonly hours: number }
  | { readonly kind: "minutes"; readonly minutes: number }
  | { readonly kind: "week" }
  | { readonly kind: "month" }
  | { readonly kind: "session" }
  | { readonly kind: "other"; readonly label: string };

export type CompactQuotaPart = {
  readonly period: CompactQuotaPeriod;
  readonly remainingPercent: number;
  readonly window: ServerProviderUsageWindow;
};

export type ComposerQuotaAccountView = {
  readonly id: string;
  readonly label: string;
  readonly email?: string;
  readonly plan?: string;
  readonly recentlyUsed: boolean;
};

export type ComposerQuotaSnapshot = {
  readonly status: "ready" | "unavailable";
  readonly reason?: ComposerQuotaReason;
  readonly source: ComposerQuotaSource;
  readonly account?: ComposerQuotaAccountView;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly checkedAt?: string;
  readonly routedAt?: string;
};

export type ComposerQuotaView =
  | { readonly key: string; readonly phase: "cleared" | "hidden" }
  | {
      readonly key: string;
      readonly phase: "unavailable";
      readonly reason: ComposerQuotaReason | "error";
    }
  | {
      readonly key: string;
      readonly phase: "pooled";
      readonly quota: PooledSourceQuota;
      readonly reason: PoolFallbackReason;
    }
  | { readonly key: string; readonly phase: "ready"; readonly snapshot: ComposerQuotaSnapshot };

export type PoolFallbackReason = "unrouted" | "unconfirmed" | "unsupported";

const MINUTE = 60;

export function composerQuotaKey(
  threadId: string | null | undefined,
  instanceId: string | null | undefined,
  model: string | null | undefined,
  environmentId?: string | null,
  isDraft = false,
): string {
  return JSON.stringify([
    environmentId ?? "",
    isDraft ? "" : (threadId ?? ""),
    instanceId ?? "",
    model ?? "",
  ]);
}

export function applyComposerQuotaKeyChange(
  previous: ComposerQuotaView | null,
  nextKey: string,
): ComposerQuotaView {
  if (previous !== null && previous.key === nextKey) return previous;
  return { key: nextKey, phase: "cleared" };
}

export function applyComposerQuotaResult(
  view: ComposerQuotaView,
  resultKey: string,
  snapshot: ComposerQuotaSnapshot,
): ComposerQuotaView {
  if (view.key !== resultKey) return view;
  if (snapshot.status === "unavailable") {
    return { key: resultKey, phase: "unavailable", reason: snapshot.reason ?? "none" };
  }
  return { key: resultKey, phase: "ready", snapshot };
}

export function compactQuotaViewLabel(view: ComposerQuotaView): string | null {
  if (view.phase !== "ready" && view.phase !== "pooled" && view.phase !== "unavailable")
    return null;
  if (view.phase === "unavailable") return "−";
  const parts = compactQuotaParts(
    view.phase === "pooled" ? view.quota.windows : view.snapshot.windows,
  );
  if (parts.length === 0) return "−";
  return formatCompactQuotaParts(parts, defaultEnglishPeriodLabel);
}

function geminiQuotaTier(value: string): "argon" | "carbon" | undefined {
  if (/^gemini-pro-orchestrator-g1-pro$/i.test(value)) return "argon";
  if (/^gemini-pro-orchestrator$/i.test(value)) return "carbon";
  const normalized = value.replace(/^gemini-pro-orchestrator-/i, "gemini-");
  return normalized.match(/^gemini(?:[- ]4)?[- ](argon|carbon)\b/i)?.[1]?.toLowerCase() as
    | "argon"
    | "carbon"
    | undefined;
}

function antigravityQuotaPool(window: ServerProviderUsageWindow) {
  const { id, label } = window;
  if (/^3p-/i.test(id) || /^Claude\s*&\s*GPT\b/i.test(label)) return "thirdParty";
  if (/^claude[-\s]/i.test(id) || /^Claude\b/i.test(label)) return "claude";
  if (/^gpt[-\s]/i.test(id) || /^GPT\b/i.test(label)) return "gpt";
  return /^gemini[-\s]/i.test(id) || /^Gemini\b/i.test(label) ? "gemini" : undefined;
}

export function windowsForSelectedModel(
  driver: string,
  selectedModel: string | null | undefined,
  windows: readonly ServerProviderUsageWindow[],
): ServerProviderUsageWindow[] {
  const model = selectedModel?.trim().toLowerCase();
  if (!model) {
    const untargeted = windows.filter((window) => !window.modelIds && !window.providerIds);
    if (driver === "cursor") {
      return untargeted.filter((window) => !/^(auto|api)percentused$/i.test(window.id));
    }
    if (driver === "opencode") return untargeted.filter((window) => !/^go_/i.test(window.id));
    if (driver === "antigravity")
      return untargeted.filter((window) => !antigravityQuotaPool(window));
    return untargeted;
  }
  const modelParts = model.split("/");
  const modelProviderPrefix = modelParts[0] ?? "";
  const slug = modelParts.at(-1) ?? model;
  const family = slug.match(/^(gemini|claude|gpt)(?:[-\s]|$)/)?.[1];
  const modelTier = geminiQuotaTier(slug);
  const matching = windows.filter((window) => {
    if (window.modelIds && !window.modelIds.some((id) => id.toLowerCase() === model)) return false;
    if (
      window.providerIds &&
      !window.providerIds.some((id) => id.toLowerCase() === modelProviderPrefix)
    ) {
      return false;
    }
    if (driver === "opencode") {
      return !/^go_/i.test(window.id) || model.startsWith("opencode-go/");
    }
    if (driver !== "antigravity") return true;
    const pool = antigravityQuotaPool(window);
    if (pool === "thirdParty") return family !== "gemini";
    const tier = geminiQuotaTier(window.id) ?? geminiQuotaTier(window.label);
    return (!pool || pool === family) && (!tier || tier === modelTier);
  });
  if (driver === "cursor") {
    const hasAuto = matching.some((window) => window.id.toLowerCase() === "autopercentused");
    const hasApi = matching.some((window) => window.id.toLowerCase() === "apipercentused");
    const autoModel = /^(auto|default|grok|composer)/i.test(model);
    if (autoModel && hasAuto) {
      return matching.filter((window) => window.id.toLowerCase() === "autopercentused");
    }
    if (!autoModel && hasApi) {
      return matching.filter((window) => window.id.toLowerCase() === "apipercentused");
    }
    return hasAuto && hasApi
      ? matching.filter((window) => window.id.toLowerCase() !== "totalpercentused")
      : matching;
  }
  if (driver !== "antigravity" || family !== "gemini" || !modelTier) return matching;
  // When a tier has its own window, use it in place of the general Gemini window of the same kind.
  const dedicated = new Set(
    matching
      .filter((window) => geminiQuotaTier(window.id) || geminiQuotaTier(window.label))
      .map((window) => window.kind),
  );
  return matching.filter(
    (window) =>
      antigravityQuotaPool(window) !== "gemini" ||
      !dedicated.has(window.kind) ||
      Boolean(geminiQuotaTier(window.id) ?? geminiQuotaTier(window.label)),
  );
}

function compactQuotaPeriod(window: ServerProviderUsageWindow): CompactQuotaPeriod {
  if (window.kind === "weekly") return { kind: "week" };
  if (window.kind === "monthly") return { kind: "month" };
  if (window.windowDurationMins !== undefined && window.windowDurationMins > 0) {
    if (window.windowDurationMins % MINUTE === 0) {
      return { kind: "hours", hours: window.windowDurationMins / MINUTE };
    }
    return { kind: "minutes", minutes: window.windowDurationMins };
  }
  if (window.kind === "session") {
    return /-5h$/i.test(window.id) || /\b5(?:h\b|[- ]hours?\b)/i.test(window.label)
      ? { kind: "hours", hours: 5 }
      : { kind: "session" };
  }
  return { kind: "other", label: window.label };
}

export function compactQuotaParts(
  windows: readonly ServerProviderUsageWindow[],
): CompactQuotaPart[] {
  const order = { session: 0, weekly: 1, monthly: 2, other: 3 };
  return [...windows]
    .sort((a, b) => order[a.kind] - order[b.kind])
    .map((window) => ({
      period: compactQuotaPeriod(window),
      remainingPercent: remainingPercent(window),
      window,
    }));
}

export function defaultEnglishPeriodLabel(period: CompactQuotaPeriod): string {
  switch (period.kind) {
    case "hours":
      return `${period.hours}h`;
    case "minutes":
      return `${period.minutes}m`;
    case "week":
      return "This week";
    case "month":
      return "This month";
    case "session":
      return "Session";
    case "other":
      return period.label;
  }
}

export function formatCompactQuotaParts(
  parts: readonly CompactQuotaPart[],
  formatPeriod: (period: CompactQuotaPeriod) => string,
): string {
  return parts.map((part) => `${formatPeriod(part.period)} ${part.remainingPercent}%`).join(" · ");
}

const MAGPIE_ORIGIN = "http://127.0.0.1:3425";

function httpOrigin(endpoint: string | undefined): string | undefined {
  if (!endpoint || !URL.canParse(endpoint)) return undefined;
  const url = new URL(endpoint);
  return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
}

function hasMagpieEndpoint(provider: ServerProvider) {
  const endpoint = provider.auth.endpoint;
  if (!endpoint || !URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  return (
    url.origin === MAGPIE_ORIGIN &&
    /^\/*$/.test(url.pathname) &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password
  );
}

function canResolveQuotaRoute(provider: ServerProvider) {
  return (
    provider.auth.status === "authenticated" ||
    (provider.driver === "codex" &&
      provider.enabled &&
      provider.status === "ready" &&
      provider.auth.status === "unknown" &&
      hasMagpieEndpoint(provider))
  );
}

export function resolveMagpiePoolSources(
  provider: ServerProvider | undefined,
  sources: UsageLimitSourceSnapshots,
): UsageLimitSourceSnapshots {
  if (!provider || !canResolveQuotaRoute(provider)) return [];
  if (
    provider.driver !== "codex" &&
    (provider.driver !== "antigravity" || provider.auth.type !== "gemini-api-key")
  )
    return [];
  const cliproxy = sources.filter((source) => source.kind === "cliproxy");
  const exact = instanceHubs(provider, cliproxy);
  if (exact.length) return exact;
  const origin = httpOrigin(provider.auth.endpoint);
  const sameOrigin = origin
    ? cliproxy.filter((source) => httpOrigin(source.origin) === origin)
    : [];
  if (sameOrigin.length) return sameOrigin;
  return hasMagpieEndpoint(provider)
    ? cliproxy.filter((source) => source.id === "magpie-subscriptions")
    : [];
}

export function classifyComposerQuotaProvider(
  provider: ServerProvider | undefined,
  sources: UsageLimitSourceSnapshots,
): "native" | "hidden" | "magpie" | "bridge" {
  if (provider && canResolveQuotaRoute(provider)) {
    if (
      provider.driver === "codex" &&
      (hasMagpieEndpoint(provider) || resolveMagpiePoolSources(provider, sources).length > 0)
    )
      return "magpie";
    if (provider.driver === "antigravity") {
      if (provider.auth.type === "gemini-api-key") return "bridge";
      if (provider.auth.type === "oauth-personal" || provider.auth.type === "oauth-business")
        return "native";
    }
  }
  return provider?.usageLimits ? "native" : "hidden";
}

export function nativeComposerQuota(
  provider: ServerProvider,
  model: string | null | undefined,
  now = Date.parse(provider.usageLimits?.checkedAt ?? ""),
): ComposerQuotaSnapshot {
  const limits = provider.usageLimits;
  const account: ComposerQuotaAccountView = {
    id: String(provider.instanceId),
    label: provider.displayName?.trim() || provider.auth.email || String(provider.instanceId),
    ...(provider.auth.email ? { email: provider.auth.email } : {}),
    ...(provider.auth.label ? { plan: provider.auth.label } : {}),
    recentlyUsed: false,
  };
  if (!limits || limits.unavailable || limits.windows.length === 0) {
    return {
      status: "unavailable",
      reason: "none",
      source: "native",
      account,
      windows: [],
      ...(limits?.checkedAt ? { checkedAt: limits.checkedAt } : {}),
    };
  }
  const windows = windowsForSelectedModel(
    provider.driver,
    model,
    effectiveUsageWindowsForAccount(provider.driver, limits, now),
  );
  if (windows.length === 0) {
    return {
      status: "unavailable",
      reason: "none",
      source: "native",
      account,
      windows: [],
      checkedAt: limits.checkedAt,
    };
  }
  return {
    status: "ready",
    source: "native",
    account,
    windows,
    checkedAt: limits.checkedAt,
  };
}

export function unavailableComposerQuota(
  source: ComposerQuotaSource,
  reason: ComposerQuotaReason,
  checkedAt?: string,
): ComposerQuotaSnapshot {
  return {
    status: "unavailable",
    reason,
    source,
    windows: [],
    ...(checkedAt ? { checkedAt } : {}),
  };
}

export interface PooledAccountQuota {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly windows: readonly ServerProviderUsageWindow[];
}

export interface PooledSourceQuota {
  readonly sourceLabel: string;
  readonly checkedAt: string;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly accounts: readonly PooledAccountQuota[];
}

export function resolvePooledSourceQuota(
  sources: UsageLimitSourceSnapshots,
  driver: ServerProvider["driver"],
  model: string | null | undefined,
  now: number,
): PooledSourceQuota | null {
  const candidates = new Map<LimitAccount, UsageLimitSourceAccount>();
  for (const source of sources) {
    for (const account of source.accounts) {
      if (account.driver !== driver || account.usageLimits.unavailable) continue;
      candidates.set(
        {
          key: JSON.stringify([source.id, account.id, account.workspaceId ?? ""]),
          driver,
          displayName: account.email?.trim() || account.id.replace(/\.json$/i, ""),
          email: account.email,
          plan: account.plan,
          accentColor: undefined,
          environments: [],
          sourceLabel: source.label,
          redeem: null,
          limits: account.usageLimits,
        },
        account,
      );
    }
  }

  const accounts: PooledAccountQuota[] = [];
  let checkedAt: string | undefined;
  let sourceLabel: string | undefined;
  const [pool] = collectLimitPools([...candidates.keys()], now, (expanded) => {
    const selected = new Map<LimitAccount, readonly LimitPoolMember[]>();
    const canonicalIds = new Map<ServerProviderUsageWindow["kind"], string>();
    for (const [account, members] of expanded) {
      const windows = windowsForSelectedModel(
        driver,
        model,
        members.map(({ window }) => window),
      );
      if (windows.length === 0) continue;
      const original = candidates.get(account)!;
      sourceLabel ??= account.sourceLabel ?? undefined;
      if (checkedAt === undefined || Date.parse(account.limits.checkedAt) > Date.parse(checkedAt)) {
        checkedAt = account.limits.checkedAt;
      }
      accounts.push({
        id: original.id,
        key: account.key,
        name: account.displayName ?? original.id,
        windows,
      });
      const kindCounts = new Map<ServerProviderUsageWindow["kind"], number>();
      const matching = members.filter(({ window }) => windows.includes(window));
      selected.set(
        account,
        driver === "codex"
          ? matching
          : matching.map((member) => {
              const { window } = member;
              const index = kindCounts.get(window.kind) ?? 0;
              kindCounts.set(window.kind, index + 1);
              const baseId = canonicalIds.get(window.kind) ?? window.id;
              canonicalIds.set(window.kind, baseId);
              return {
                ...member,
                window: { ...window, id: index === 0 ? baseId : `${baseId}#${index}` },
              };
            }),
      );
    }
    return selected;
  });
  if (!pool?.windows.length || checkedAt === undefined || sourceLabel === undefined) return null;

  const windows: ServerProviderUsageWindow[] = pool.windows.map((poolWindow) => {
    const windowDurationMins = poolWindow.members.find(
      (member) => member.window.windowDurationMins !== undefined,
    )?.window.windowDurationMins;
    const resetsAt = poolWindow.resets[0]?.member.window.resetsAt;
    return {
      id: poolWindow.id,
      kind: poolWindow.kind,
      label: poolWindow.label,
      usedPercent: Math.max(0, Math.min(100, 100 - poolWindow.remainingPercent)),
      ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    };
  });

  return { sourceLabel, checkedAt, windows, accounts };
}

export function findProvider(
  providers: readonly ServerProvider[],
  instanceId: ProviderInstanceId | string | null | undefined,
): ServerProvider | undefined {
  if (instanceId === undefined || instanceId === null || instanceId === "") return undefined;
  return providers.find((provider) => provider.instanceId === instanceId);
}
