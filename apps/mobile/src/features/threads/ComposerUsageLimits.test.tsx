import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Pressable: ({ children }: { children?: ReactNode }) => <button type="button">{children}</button>,
  ScrollView: ({
    children,
    alwaysBounceVertical,
    bounces,
    refreshControl,
  }: {
    children?: ReactNode;
    alwaysBounceVertical?: boolean;
    bounces?: boolean;
    refreshControl?: ReactNode;
  }) => (
    <div data-bounces={bounces} data-always-bounce={alwaysBounceVertical}>
      {refreshControl}
      {children}
    </div>
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/RefreshControl", () => ({
  RefreshControl: ({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) => (
    <button type="button" data-refresh-control data-refreshing={refreshing} onClick={onRefresh} />
  ),
}));
vi.mock("../usage/UsageLimitsSection", () => ({
  AccountLimits: () => null,
  ResetCredits: () => null,
}));

import { ComposerUsageLimits } from "./ComposerUsageLimits";

const report: UsageLimitsReport = {
  createdAt: "2026-12-06T10:00:00.000Z",
  accounts: [],
  notices: [],
};
const environmentId = EnvironmentId.make("composer-limits-test");

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    container,
    render: (props: Pick<ComponentProps<typeof ComposerUsageLimits>, "refreshing" | "onRefresh">) =>
      act(() =>
        root.render(
          <ComposerUsageLimits
            report={report}
            environmentId={environmentId}
            maxHeight={300}
            onClose={() => {}}
            {...props}
          />,
        ),
      ),
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("enables vertical bounce and calls the supplied pull-to-refresh handler once", () => {
  using test = fixture();
  const onRefresh = vi.fn();
  test.render({ onRefresh, refreshing: false });

  expect(
    test.container.querySelector("[data-always-bounce='true'][data-bounces='true']"),
  ).not.toBeNull();
  const refreshControl = test.container.querySelector<HTMLButtonElement>("[data-refresh-control]");
  expect(refreshControl?.getAttribute("data-refreshing")).toBe("false");
  act(() => refreshControl?.click());
  expect(onRefresh).toHaveBeenCalledTimes(1);

  test.render({ onRefresh, refreshing: true });
  expect(
    test.container.querySelector("[data-refresh-control]")?.getAttribute("data-refreshing"),
  ).toBe("true");
});

it("keeps bounce disabled and omits the refresh control when no handler is supplied", () => {
  using test = fixture();
  test.render({});

  expect(
    test.container.querySelector("[data-bounces='false'][data-always-bounce='false']"),
  ).not.toBeNull();
  expect(test.container.querySelector("[data-refresh-control]")).toBeNull();
});
