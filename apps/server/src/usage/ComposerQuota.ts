import type { ComposerQuotaInput, ComposerQuotaResult } from "@t3tools/contracts/composerQuota";
import type { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  classifyComposerQuotaProvider,
  nativeComposerQuota,
  resolveMagpiePoolSources,
  unavailableComposerQuota,
  windowsForSelectedModel,
} from "@t3tools/shared/composerQuota";
import { effectiveUsageWindowsForAccount } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Matches the bridge's on-disk session key.
import * as NodeCrypto from "node:crypto";

import { localMagpieConfigDir, lookupMagpieThreadQuota } from "./MagpieThreadQuota.ts";

export function selectMagpieThreadRecord(
  records: readonly OrchestrationV2ProviderThread[],
  activeId: ProviderThreadId | null,
  instanceId: ProviderInstanceId | undefined,
) {
  const active = records.find((record) => record.id === activeId);
  if (instanceId === undefined || active?.providerInstanceId === instanceId) return active;
  const matching = records.filter((record) => record.providerInstanceId === instanceId);
  const ordinal = matching.reduce((max, record) => Math.max(max, record.lastRunOrdinal ?? 0), -1);
  const latest = matching.filter((record) => (record.lastRunOrdinal ?? 0) === ordinal);
  const [selected] = latest;
  if (
    latest.some(
      (record) =>
        record.driver !== selected?.driver ||
        record.nativeThreadRef?.driver !== selected?.nativeThreadRef?.driver ||
        record.nativeThreadRef?.nativeId !== selected?.nativeThreadRef?.nativeId ||
        record.nativeThreadRef?.strength !== selected?.nativeThreadRef?.strength,
    )
  )
    return undefined;
  return selected;
}

export function magpieThreadIdentity(
  record: OrchestrationV2ProviderThread | undefined,
  provider: ServerProvider | undefined,
) {
  const ref = record?.nativeThreadRef;
  if (
    !record ||
    !provider ||
    record.providerInstanceId !== provider.instanceId ||
    !ref?.nativeId?.trim() ||
    ref.strength !== "strong" ||
    ref.driver !== record.driver ||
    ref.driver !== provider.driver
  )
    return undefined;
  if (ref.driver === "codex") return { session: ref.nativeId, provider: "codex" } as const;
  if (ref.driver === "antigravity") {
    return {
      session: "t3-agy-" + NodeCrypto.createHash("sha256").update(ref.nativeId).digest("hex"),
      provider: "antigravity-bridge",
    } as const;
  }
  return undefined;
}

export const resolveComposerQuota = Effect.fn("ComposerQuota.resolve")(function* (
  input: ComposerQuotaInput,
  provider: ServerProvider | undefined,
  sources: UsageLimitSourceSnapshots,
  identity: ReturnType<typeof magpieThreadIdentity>,
) {
  if (!provider) return unavailableComposerQuota("native", "none");
  const classification = classifyComposerQuotaProvider(provider, sources);
  const now = yield* Clock.currentTimeMillis;
  if (classification === "native" || classification === "hidden") {
    return nativeComposerQuota(provider, input.model, now);
  }
  const lookup =
    identity === undefined
      ? ({ kind: input.threadId === undefined ? "unrouted" : "unconfirmed" } as const)
      : yield* Effect.promise(() =>
          lookupMagpieThreadQuota(localMagpieConfigDir(), identity.session, identity.provider),
        );
  if (lookup.kind !== "confirmed") {
    return classification === "bridge" && resolveMagpiePoolSources(provider, sources).length === 0
      ? nativeComposerQuota(provider, input.model, now)
      : unavailableComposerQuota("magpie", lookup.kind);
  }
  const { quota } = lookup;
  const windows = windowsForSelectedModel(
    provider.driver,
    input.model,
    effectiveUsageWindowsForAccount(
      provider.driver,
      { checkedAt: quota.checkedAt, windows: quota.windows },
      now,
    ),
  );
  return {
    status: windows.length ? "ready" : "unavailable",
    ...(windows.length ? {} : { reason: "none" as const }),
    source: "magpie",
    account: { id: quota.account, label: quota.account, recentlyUsed: true },
    windows,
    checkedAt: quota.checkedAt,
    routedAt: quota.routedAt,
  } satisfies ComposerQuotaResult;
});
