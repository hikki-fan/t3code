import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useLocale, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { mobilePreferencesAtom } from "../../state/preferences";
import { useProjects, useThreadShells } from "../../state/entities";
import { publishAgentActivityWidget } from "../../widgets/publishAgentActivityWidget";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  dismissEndedAgentLiveActivities,
  endAgentLiveActivity,
  getAgentLiveActivities,
  startAgentLiveActivity,
} from "./agentLiveActivity";
import { supportsLocalLiveActivities } from "./capabilities";
import {
  LOCAL_LIVE_ACTIVITY_DISMISS_AFTER_MS,
  LOCAL_LIVE_ACTIVITY_STALE_AFTER_MS,
  RECENTLY_FINISHED_RETENTION_MS,
  buildLocalAgentActivityAggregate,
  buildLocalAgentActivityProps,
  localAgentActivitySignature,
  updateRecentlyFinishedThreads,
  type RecentlyFinishedThread,
} from "./localAgentActivity";

function endAllLocalLiveActivities() {
  try {
    dismissEndedAgentLiveActivities();
  } catch (error) {
    console.warn("Could not dismiss ended local Live Activities", error);
  }
  try {
    for (const activity of getAgentLiveActivities()) {
      endAgentLiveActivity(activity).catch((error: unknown) => {
        console.warn("Could not end local Live Activity", error);
      });
    }
  } catch (error) {
    console.warn("Could not inspect active local Live Activities", error);
  }
}

export function LocalAgentActivityCoordinator() {
  if (Platform.OS !== "ios" || hasCloudPublicConfig()) {
    return null;
  }
  return <LocalAgentActivityCoordinatorActive />;
}

function LocalAgentActivityCoordinatorActive() {
  const threads = useThreadShells();
  const projects = useProjects();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const resolve = useMessages();
  const locale = useLocale();
  const [refreshTick, setRefreshTick] = useState(0);
  const [foregroundTick, setForegroundTick] = useState(0);

  const previousActiveKeysRef = useRef<Set<string>>(new Set());
  const recentlyFinishedRef = useRef<Map<string, RecentlyFinishedThread>>(new Map());
  const lastWidgetSignatureRef = useRef<string | null>(null);
  const lastLiveActivitySignatureRef = useRef<string | null>(null);
  const lastLiveActivitiesEnabledRef = useRef<boolean | null>(null);
  const lastForegroundTickRef = useRef<number>(0);

  const preferencesReady =
    AsyncResult.isSuccess(preferencesResult) || AsyncResult.isFailure(preferencesResult);
  const liveActivitiesEnabled = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.liveActivitiesEnabled !== false
    : true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resyncs local widgets and ActivityKit stale deadlines when the app returns to the foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setForegroundTick((tick) => tick + 1);
      }
    });
    return () => {
      subscription.remove();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Projects live local thread states to the home-screen widget and local ActivityKit Live Activities.
  useEffect(() => {
    const widgetsAvailable = supportsLocalLiveActivities();
    const now = Date.now();
    const foregroundChanged = lastForegroundTickRef.current !== foregroundTick;
    lastForegroundTickRef.current = foregroundTick;

    const { activeKeys, recentlyFinished } = updateRecentlyFinishedThreads({
      threads,
      previousActiveKeys: previousActiveKeysRef.current,
      previousFinished: recentlyFinishedRef.current,
      now,
    });
    previousActiveKeysRef.current = activeKeys;
    recentlyFinishedRef.current = recentlyFinished;

    const { aggregate, hasRows } = buildLocalAgentActivityAggregate({
      threads,
      projects,
      recentlyFinished,
      now,
      resolve,
    });
    const signature = localAgentActivitySignature(aggregate, locale);

    if (widgetsAvailable && (foregroundChanged || lastWidgetSignatureRef.current !== signature)) {
      lastWidgetSignatureRef.current = signature;
      publishAgentActivityWidget(
        { kind: "snapshot", aggregate: hasRows ? aggregate : null },
        resolve,
      ).catch((error: unknown) => {
        console.warn("Could not publish local agent activity widget", error);
      });
    }

    if (widgetsAvailable && preferencesReady) {
      const enabledChanged = lastLiveActivitiesEnabledRef.current !== liveActivitiesEnabled;
      lastLiveActivitiesEnabledRef.current = liveActivitiesEnabled;
      if (!liveActivitiesEnabled) {
        if (enabledChanged || lastLiveActivitySignatureRef.current !== null || foregroundChanged) {
          lastLiveActivitySignatureRef.current = null;
          endAllLocalLiveActivities();
        }
      } else {
        try {
          let activities = getAgentLiveActivities();
          if (activities.length > 1) {
            for (const extra of activities.slice(1)) {
              endAgentLiveActivity(extra).catch((error: unknown) => {
                console.warn("Could not clean up duplicate local Live Activity", error);
              });
            }
            activities = activities.slice(0, 1);
          }

          const currentActivity = activities[0] ?? null;
          const staleDate = new Date(now + LOCAL_LIVE_ACTIVITY_STALE_AFTER_MS);
          const props = buildLocalAgentActivityProps(aggregate, resolve);

          if (aggregate.activeCount > 0) {
            if (currentActivity) {
              if (foregroundChanged || lastLiveActivitySignatureRef.current !== signature) {
                lastLiveActivitySignatureRef.current = signature;
                currentActivity.update(props, staleDate).catch((error: unknown) => {
                  console.warn("Could not update local Live Activity", error);
                });
              }
            } else if (AppState.currentState === "active") {
              dismissEndedAgentLiveActivities();
              startAgentLiveActivity(props, staleDate);
              lastLiveActivitySignatureRef.current = signature;
            }
          } else if (currentActivity) {
            lastLiveActivitySignatureRef.current = null;
            if (hasRows) {
              endAgentLiveActivity(currentActivity, {
                dismissAfterDate: new Date(now + LOCAL_LIVE_ACTIVITY_DISMISS_AFTER_MS),
                props,
                contentDate: new Date(now),
              }).catch((error: unknown) => {
                console.warn("Could not end local Live Activity with outcome", error);
              });
            } else {
              endAgentLiveActivity(currentActivity).catch((error: unknown) => {
                console.warn("Could not end idle local Live Activity", error);
              });
            }
          } else {
            lastLiveActivitySignatureRef.current = null;
          }
        } catch (error) {
          console.warn("Could not reconcile local Live Activity", error);
        }
      }
    }

    if (recentlyFinished.size === 0) return;
    let nextExpiryMs = Infinity;
    for (const entry of recentlyFinished.values()) {
      nextExpiryMs = Math.min(nextExpiryMs, entry.finishedAt + RECENTLY_FINISHED_RETENTION_MS);
    }
    const delayMs = Math.max(1_000, nextExpiryMs - now + 250);
    const timer = setTimeout(() => {
      setRefreshTick((tick) => tick + 1);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [
    threads,
    projects,
    preferencesReady,
    liveActivitiesEnabled,
    locale,
    resolve,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-runs reconciliation when a finished-thread retention timer expires.
    refreshTick,
    foregroundTick,
  ]);

  return null;
}
