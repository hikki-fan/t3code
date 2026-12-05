import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  applyComposerQuotaResult,
  classifyComposerQuotaProvider,
  composerQuotaKey,
  findProvider,
  nativeComposerQuota,
  resolveMagpiePoolSources,
  resolvePooledSourceQuota,
  windowsForSelectedModel,
  type ComposerQuotaView,
  type PoolFallbackReason,
} from "@t3tools/shared/composerQuota";
import { effectiveUsageWindowsForAccount } from "@t3tools/shared/usageLimits";

import { refreshEnvironmentLimits } from "../usage/usageLimitsRefresh";
import { queryThreadComposerQuota } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { appAtomRegistry } from "../../state/atom-registry";
import { useNowMinuteMs } from "../../lib/clock";

const DETAIL_POLL_MS = 30_000;

type Resolution =
  | ComposerQuotaView
  | { readonly phase: "fallback"; readonly reason: PoolFallbackReason };

export function useComposerQuota(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly isDraft: boolean;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly model: string | null | undefined;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly connected: boolean;
  readonly configReady: boolean;
  readonly composerQuotaSupported: boolean;
  readonly latestRunMarker: string;
  readonly detailOpen: boolean;
}) {
  const { environmentId, model } = input;
  const threadId = input.isDraft ? undefined : input.threadId;
  const key = composerQuotaKey(
    input.threadId,
    input.instanceId,
    model,
    environmentId,
    input.isDraft,
  );
  const provider = findProvider(input.providers, input.instanceId);
  const classification = classifyComposerQuotaProvider(provider, input.sources);
  const sources = resolveMagpiePoolSources(provider, input.sources);
  const now = useNowMinuteMs(input.detailOpen && classification !== "hidden");
  const request = useAtomCommand(queryThreadComposerQuota, {
    reportFailure: false,
    reportDefect: false,
  });
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly revision: string;
    readonly resolution: Resolution;
  }>();
  const requestSeqRef = useRef(0);
  const currentRequest = useRef<AbortController | null>(null);
  const ready = input.connected && input.configReady;
  const canQuery =
    ready &&
    threadId !== undefined &&
    provider !== undefined &&
    (classification === "magpie" || classification === "bridge");
  const revision = JSON.stringify([
    environmentId,
    input.connected,
    input.configReady,
    input.composerQuotaSupported,
    input.latestRunMarker,
    classification,
    provider?.auth,
    provider?.usageLimits,
    sources,
  ]);
  const initial: ComposerQuotaView = { key, phase: "cleared" };
  const native = () =>
    provider?.usageLimits
      ? applyComposerQuotaResult(initial, key, nativeComposerQuota(provider, model, now))
      : ({ key, phase: "hidden" } as const);
  const fallback = (reason: PoolFallbackReason): ComposerQuotaView => {
    const quota = provider && resolvePooledSourceQuota(sources, provider.driver, model, now);
    if (quota) return { key, phase: "pooled", quota, reason };
    if (classification === "bridge" && sources.length === 0 && provider?.usageLimits)
      return native();
    if (classification === "bridge" && sources.length === 0 && !threadId)
      return { key, phase: "hidden" };
    return { key, phase: "unavailable", reason };
  };
  let view: ComposerQuotaView = initial;
  if (classification === "hidden") view = { key, phase: "hidden" };
  else if (classification === "native") view = native();
  else if (!threadId) view = fallback("unrouted");
  else if (ready && loaded?.key === key && loaded.revision === revision) {
    view =
      loaded.resolution.phase === "fallback"
        ? fallback(loaded.resolution.reason)
        : loaded.resolution;
  }

  const commit = useEffectEvent(
    (
      resultKey: string,
      resultRevision: string,
      seq: number,
      signal: AbortSignal,
      resolution: Resolution,
    ) => {
      if (
        key === resultKey &&
        revision === resultRevision &&
        seq === requestSeqRef.current &&
        !signal.aborted
      ) {
        setLoaded({ key, revision, resolution });
      }
    },
  );

  const load = useEffectEvent(async (requestKey: string, requestRevision: string) => {
    if (requestKey !== key || requestRevision !== revision) return;
    if (!canQuery || !threadId || !provider || currentRequest.current) return;
    const controller = new AbortController();
    currentRequest.current = controller;
    const seq = ++requestSeqRef.current;
    const resolution = await request(
      {
        environmentId,
        input: {
          threadId,
          instanceId: provider.instanceId,
          composerQuotaSupported: input.composerQuotaSupported,
          ...(model == null ? {} : { model }),
        },
      },
      { signal: controller.signal },
    )
      .then((result): Resolution => {
        if (result._tag !== "Success") return { key, phase: "unavailable", reason: "error" };
        if (result.value.kind === "missing") return { phase: "fallback", reason: "unsupported" };
        if (result.value.kind === "modern") {
          const quota = result.value.quota;
          const reason = quota.reason;
          return quota.source === "magpie" &&
            quota.status === "unavailable" &&
            (reason === "unrouted" || reason === "unconfirmed" || reason === "unsupported")
            ? { phase: "fallback", reason }
            : applyComposerQuotaResult(initial, key, quota);
        }
        const quota = result.value.quota;
        if (quota === null) return { phase: "fallback", reason: "unconfirmed" };
        const windows = windowsForSelectedModel(
          provider.driver,
          model,
          effectiveUsageWindowsForAccount(
            provider.driver,
            { checkedAt: quota.checkedAt, windows: quota.windows },
            now,
          ),
        );
        return applyComposerQuotaResult(initial, key, {
          status: windows.length ? "ready" : "unavailable",
          reason: "none",
          source: "magpie",
          account: { id: quota.account, label: quota.account, recentlyUsed: true },
          checkedAt: quota.checkedAt,
          routedAt: quota.routedAt,
          windows,
        });
      })
      .catch((): Resolution => ({ key, phase: "unavailable", reason: "error" }))
      .finally(() => {
        if (currentRequest.current === controller) currentRequest.current = null;
      });
    commit(requestKey, requestRevision, seq, controller.signal, resolution);
  });

  const shouldLoadOnEffect = useEffectEvent((closingSheet: boolean) => {
    if (!closingSheet) return true;
    return !(ready && loaded?.key === key && loaded.revision === revision);
  });

  const requestContext = useRef<{ key: string; revision: string; opened: boolean } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the in-flight RPC for the current thread, snapshot and sheet lifecycle.
  useEffect(() => {
    const previous = requestContext.current;
    requestContext.current = { key, revision, opened: input.detailOpen };
    const closingSheet = Boolean(
      previous?.key === key &&
      previous.revision === revision &&
      previous.opened &&
      !input.detailOpen,
    );
    if (shouldLoadOnEffect(closingSheet)) {
      void load(key, revision);
    }
    return () => {
      currentRequest.current?.abort();
      currentRequest.current = null;
    };
  }, [key, revision, input.detailOpen]);

  const detailOpen = input.detailOpen && view.phase !== "hidden";
  const poll = useEffectEvent(() => {
    void refreshEnvironmentLimits(appAtomRegistry, environmentId, { automatic: true });
    void load(key, revision);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the native app-state listener and the foreground polling interval.
  useEffect(() => {
    if (!detailOpen || !ready) return;
    let interval: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (interval === undefined) interval = setInterval(poll, DETAIL_POLL_MS);
    };
    const stop = () => {
      clearInterval(interval);
      interval = undefined;
    };
    if (AppState.currentState === "active") start();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") start();
      else stop();
    });
    return () => {
      stop();
      subscription.remove();
    };
  }, [detailOpen, ready]);

  return { view };
}
