import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { expect, it } from "vite-plus/test";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/environmentMachineSymbols";
import { findAppBarMenuItem } from "../../components/ui/menuActionItems";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";

function environment(
  environmentId: string,
  environmentLabel: string,
  isEnabled: boolean,
): WorkspaceEnvironment {
  return {
    environmentId: environmentId as EnvironmentId,
    environmentLabel,
    displayUrl: "",
    isRelayManaged: false,
    isPinned: false,
    isEnabled,
    connectionState: isEnabled ? "connected" : "available",
    connectionError: null,
    connectionErrorTraceId: null,
  };
}

it("offers only switched-on environments, sorted by label", () => {
  const machines = new Map<EnvironmentId, EnvironmentMachineKind>([
    ["env-studio" as EnvironmentId, "mac-studio"],
    ["env-desk" as EnvironmentId, "linux"],
  ]);
  expect(
    homeListFilterEnvironments([
      environment("env-studio", "Studio", true),
      environment("env-laptop", "Laptop", false),
      environment("env-desk", "Desk", true),
    ], machines),
  ).toEqual([
    {
      environmentId: "env-desk",
      label: "Desk",
      icon: ENVIRONMENT_MACHINE_SYMBOLS.linux,
      connectionState: "connected",
      isPinned: false,
    },
    {
      environmentId: "env-studio",
      label: "Studio",
      icon: ENVIRONMENT_MACHINE_SYMBOLS["mac-studio"],
      connectionState: "connected",
      isPinned: false,
    },
  ]);
});

it("filters to an environment whose ID is all instead of resetting on Android", () => {
  const changes: (EnvironmentId | null)[] = [];
  const items = buildHomeListFilterMenuItems({
    environments: [
      {
        environmentId: "all" as EnvironmentId,
        label: "Alpha",
        icon: ENVIRONMENT_MACHINE_SYMBOLS.server,
      },
    ],
    projects: [],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    onEnvironmentChange: (environmentId) => changes.push(environmentId),
    onProjectChange: () => {},
  });
  findAppBarMenuItem(items, "environment:all")?.onPress();
  expect(changes).toEqual(["all"]);
});

it("offers a layout toggle between grouped and flat lists", () => {
  const layouts: string[] = [];
  const items = buildHomeListFilterMenuItems({
    environments: [],
    projects: [],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    threadListLayout: "grouped",
    onEnvironmentChange: () => {},
    onProjectChange: () => {},
    onThreadListLayoutChange: (layout) => layouts.push(layout),
  });
  findAppBarMenuItem(items, "thread-list-layout:flat")?.onPress();
  expect(layouts).toEqual(["flat"]);
  expect(findAppBarMenuItem(items, "thread-list-layout:grouped")?.selected).toBe(true);
  expect(findAppBarMenuItem(items, "thread-list-layout:flat")?.selected).toBe(false);
});
