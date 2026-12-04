import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  applyComposerQuotaKeyChange,
  applyComposerQuotaResult,
  composerQuotaKey,
  findProvider,
  isMagpieRoutedProvider,
  nativeComposerQuota,
  unavailableComposerQuota,
  type ComposerQuotaSnapshot,
  type ComposerQuotaView,
} from "@t3tools/shared/composerQuota";

import { refreshEnvironmentLimits } from "../usage/usageLimitsRefresh";
import { getComposerQuota } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { appAtomRegistry } from "../../lib/runtime";

const DETAIL_POLL_MS = 30_000;

export function useComposerQuota(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly isDraft: boolean;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly model: string | null | undefined;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly composerQuotaSupported: boolean;
  readonly detailOpen: boolean;
}): {
  readonly view: ComposerQuotaView;
} {
  const key = composerQuotaKey(
    input.isDraft ? null : input.threadId,
    input.instanceId,
    input.model,
  );
  const [view, setView] = useState<ComposerQuotaView>({ key, phase: "cleared" });
  if (view.key !== key) {
    setView(applyComposerQuotaKeyChange(view, key));
  }

  const requestQuota = useAtomCommand(getComposerQuota, {
    reportFailure: false,
    reportDefect: false,
  });
  const requestQuotaRef = useRef(requestQuota);
  requestQuotaRef.current = requestQuota;
  const inputRef = useRef(input);
  inputRef.current = input;

  const usageRevision = usageDataRevision(input.providers, input.sources, input.instanceId);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const current = inputRef.current;
      const provider = findProvider(current.providers, current.instanceId);
      const apply = (snapshot: ComposerQuotaSnapshot) => {
        if (signal?.aborted) return;
        setView((existing) => applyComposerQuotaResult(existing, key, snapshot));
      };
      if (!current.instanceId || !provider) {
        apply(unavailableComposerQuota("native", "none"));
        return;
      }
      if (!isMagpieRoutedProvider(provider, current.sources)) {
        apply(nativeComposerQuota(provider, current.model));
        return;
      }
      if (!current.composerQuotaSupported) {
        apply(unavailableComposerQuota("magpie", "unsupported"));
        return;
      }
      if (current.isDraft || current.threadId === undefined) {
        apply(unavailableComposerQuota("magpie", "unrouted"));
        return;
      }
      const result = await requestQuotaRef.current(
        {
          environmentId: current.environmentId,
          input: {
            threadId: current.threadId,
            instanceId: current.instanceId,
            ...(current.model ? { model: current.model } : {}),
          },
        },
        { signal },
      );
      if (signal?.aborted) return;
      if (result._tag === "Success") {
        apply(result.value);
        return;
      }
      apply(unavailableComposerQuota("magpie", "unsupported"));
    },
    [key],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, usageRevision]);

  useEffect(() => {
    if (!input.detailOpen) return;
    let interval: ReturnType<typeof setInterval> | null = null;
    const poll = () => {
      void refreshEnvironmentLimits(appAtomRegistry, input.environmentId, { automatic: true });
      void load();
    };
    const start = () => {
      if (interval !== null) return;
      interval = setInterval(poll, DETAIL_POLL_MS);
    };
    const stop = () => {
      if (interval === null) return;
      clearInterval(interval);
      interval = null;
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
  }, [input.detailOpen, input.environmentId, load]);

  return { view };
}

function usageDataRevision(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  instanceId: ProviderInstanceId | undefined,
): string {
  const provider = findProvider(providers, instanceId);
  return [
    provider?.usageLimits?.checkedAt ?? "",
    ...sources.map((source) => source.checkedAt),
  ].join("|");
}
