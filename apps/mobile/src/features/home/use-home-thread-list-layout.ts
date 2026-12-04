import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import type { HomeThreadListLayout } from "./home-thread-list-layout";

export function useHomeThreadListLayout() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const threadListLayout: HomeThreadListLayout =
    loaded && preferencesResult.value.threadListLayout === "flat" ? "flat" : "grouped";
  const collapsedProjectGroups = loaded
    ? preferencesResult.value.collapsedProjectGroups
    : undefined;
  const collapsedProjectKeys = useMemo(
    () => new Set(collapsedProjectGroups ?? []),
    [collapsedProjectGroups],
  );

  const setThreadListLayout = (layout: HomeThreadListLayout) => {
    if (!loaded) return;
    void savePreferences({ threadListLayout: layout });
  };
  const toggleProjectGroup = (scopeKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const currentKeys = current.collapsedProjectGroups ?? [];
        const collapsed = currentKeys.includes(scopeKey);
        return {
          collapsedProjectGroups: collapsed
            ? currentKeys.filter((key) => key !== scopeKey)
            : [...currentKeys, scopeKey],
        };
      },
    });
  };

  return {
    loaded,
    threadListLayout,
    collapsedProjectKeys,
    setThreadListLayout,
    toggleProjectGroup,
  } as const;
}
