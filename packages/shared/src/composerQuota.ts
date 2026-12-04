import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";

import { instanceHubs, remainingPercent } from "./usageLimits.ts";

export const COMPOSER_QUOTA_CAPABILITY = "composerQuota" as const;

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
};

export type ComposerQuotaView =
  | { readonly key: string; readonly phase: "cleared" }
  | { readonly key: string; readonly phase: "unavailable"; readonly reason: ComposerQuotaReason }
  | { readonly key: string; readonly phase: "ready"; readonly snapshot: ComposerQuotaSnapshot };

export type MagpieServedHint = {
  readonly emails?: readonly string[];
  readonly ids?: readonly string[];
  readonly labels?: readonly string[];
};

const MINUTE = 60;

export function composerQuotaKey(
  threadId: string | null | undefined,
  instanceId: string | null | undefined,
  model: string | null | undefined,
): string {
  return `${threadId ?? ""}::${instanceId ?? ""}::${model ?? ""}`;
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
  if (view.phase === "cleared") return null;
  if (view.phase === "unavailable") return "—";
  const parts = compactQuotaParts(view.snapshot.windows);
  if (parts.length === 0) return "—";
  return formatCompactQuotaParts(parts, defaultEnglishPeriodLabel);
}

/** Gemini models use gemini-* windows; Claude and GPT models use 3p-* (Claude & GPT) windows. */
export function antigravityPoolMatchesModel(windowId: string, model: string): boolean {
  const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
  const pool = windowId.match(/^(gemini|3p)-/)?.[1];
  if (pool === undefined || family === undefined) return true;
  return (pool === "gemini") === (family === "gemini");
}

export function windowsForSelectedModel(
  driver: ServerProvider["driver"] | string,
  model: string | null | undefined,
  windows: readonly ServerProviderUsageWindow[],
): ServerProviderUsageWindow[] {
  return windows.filter((window) => {
    if (
      model !== undefined &&
      model !== null &&
      model.length > 0 &&
      window.modelIds !== undefined &&
      !window.modelIds.includes(model)
    ) {
      return false;
    }
    if (driver === "antigravity" && model !== undefined && model !== null && model.length > 0) {
      return antigravityPoolMatchesModel(window.id, model);
    }
    return true;
  });
}

export function compactQuotaPeriod(window: ServerProviderUsageWindow): CompactQuotaPeriod {
  if (window.kind === "weekly") return { kind: "week" };
  if (window.kind === "monthly") return { kind: "month" };
  if (window.windowDurationMins !== undefined && window.windowDurationMins > 0) {
    if (window.windowDurationMins % MINUTE === 0) {
      return { kind: "hours", hours: window.windowDurationMins / MINUTE };
    }
    return { kind: "minutes", minutes: window.windowDurationMins };
  }
  if (window.kind === "session") return { kind: "session" };
  return { kind: "other", label: window.label };
}

export function compactQuotaParts(
  windows: readonly ServerProviderUsageWindow[],
): CompactQuotaPart[] {
  return windows.map((window) => ({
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
  return parts
    .map((part) => `${formatPeriod(part.period)} ${part.remainingPercent}%`)
    .join(" · ");
}

export function isMagpieRoutedProvider(
  provider: ServerProvider | undefined,
  sources: UsageLimitSourceSnapshots,
): boolean {
  if (!provider) return false;
  if (provider.driver !== "codex" && provider.driver !== "antigravity") return false;
  return instanceHubs(provider, sources).length > 0;
}

export function nativeComposerQuota(
  provider: ServerProvider,
  model: string | null | undefined,
): ComposerQuotaSnapshot {
  const limits = provider.usageLimits;
  const account: ComposerQuotaAccountView = {
    id: String(provider.instanceId),
    label:
      provider.displayName?.trim() ||
      provider.auth.email ||
      String(provider.instanceId),
    ...(provider.auth.email ? { email: provider.auth.email } : {}),
    recentlyUsed: false,
  };
  if (!limits || limits.unavailable || limits.windows.length === 0) {
    return {
      status: "unavailable",
      reason: limits?.unavailable ? "none" : "none",
      source: "native",
      account,
      windows: [],
      ...(limits?.checkedAt ? { checkedAt: limits.checkedAt } : {}),
    };
  }
  const windows = windowsForSelectedModel(provider.driver, model, limits.windows);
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

function normalizeIdentity(value: string): string {
  return value.trim().toLowerCase();
}

function uniqueMatches(
  accounts: readonly UsageLimitSourceAccount[],
  candidates: readonly string[],
  pick: (account: UsageLimitSourceAccount) => string | undefined,
): UsageLimitSourceAccount | null {
  const wanted = new Set(candidates.map(normalizeIdentity).filter((value) => value.length > 0));
  if (wanted.size === 0) return null;
  const matched = accounts.filter((account) => {
    const value = pick(account);
    return value !== undefined && wanted.has(normalizeIdentity(value));
  });
  return matched.length === 1 ? (matched[0] ?? null) : null;
}

/**
 * Bind a Magpie `served` hint to exactly one hub account. Zero or several
 * matches are unconfirmed — never fall back to another account in the pool.
 */
export function matchMagpieServedAccount(
  accounts: readonly UsageLimitSourceAccount[],
  hint: MagpieServedHint,
  driver?: ServerProvider["driver"] | string,
): UsageLimitSourceAccount | null {
  const pool =
    driver === undefined ? accounts : accounts.filter((account) => account.driver === driver);
  return (
    uniqueMatches(pool, hint.emails ?? [], (account) => account.email) ??
    uniqueMatches(pool, hint.ids ?? [], (account) => account.id) ??
    uniqueMatches(pool, hint.labels ?? [], (account) => account.email) ??
    uniqueMatches(pool, hint.labels ?? [], (account) => account.id)
  );
}

export function magpieAccountSnapshot(
  account: UsageLimitSourceAccount,
  model: string | null | undefined,
  sourceLabel?: string,
): ComposerQuotaSnapshot {
  const windows = windowsForSelectedModel(account.driver, model, account.usageLimits.windows);
  const label =
    account.email?.trim() ||
    sourceLabel?.trim() ||
    account.id;
  const view: ComposerQuotaAccountView = {
    id: account.id,
    label,
    ...(account.email ? { email: account.email } : {}),
    ...(account.plan ? { plan: account.plan } : {}),
    recentlyUsed: true,
  };
  if (account.usageLimits.unavailable || windows.length === 0) {
    return {
      status: "unavailable",
      reason: "none",
      source: "magpie",
      account: view,
      windows: [],
      checkedAt: account.usageLimits.checkedAt,
    };
  }
  return {
    status: "ready",
    source: "magpie",
    account: view,
    windows,
    checkedAt: account.usageLimits.checkedAt,
  };
}

export function findProvider(
  providers: readonly ServerProvider[],
  instanceId: ProviderInstanceId | string | null | undefined,
): ServerProvider | undefined {
  if (instanceId === undefined || instanceId === null || instanceId === "") return undefined;
  return providers.find((provider) => provider.instanceId === instanceId);
}
