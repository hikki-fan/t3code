import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import type { HomeThreadListLayout } from "./home-thread-list-layout";

export function useHomeThreadListLayout() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const threadListLayout: HomeThreadListLayout =
    loaded && preferencesResult.value.boringSidebarEnabled === true ? "grouped" : "flat";

  const setThreadListLayout = (layout: HomeThreadListLayout) => {
    if (!loaded) return;
    void savePreferences({ boringSidebarEnabled: layout === "grouped" });
  };

  return { threadListLayout, setThreadListLayout } as const;
}
