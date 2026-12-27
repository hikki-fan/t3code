import type { ComposerQuotaView } from "@t3tools/shared/composerQuota";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-spinner="true" />,
  Pressable: ({
    children,
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: ({
    children,
    alwaysBounceVertical,
    refreshControl,
  }: {
    children?: ReactNode;
    alwaysBounceVertical?: boolean;
    refreshControl?: ReactNode;
  }) => (
    <div data-always-bounce={alwaysBounceVertical ? "true" : "false"}>
      {refreshControl}
      {children}
    </div>
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/RefreshControl", () => ({
  RefreshControl: ({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) => (
    <div
      data-refresh-control="true"
      data-refreshing={refreshing ? "true" : "false"}
      onClick={onRefresh}
    />
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("@t3tools/client-runtime/relative-time", () => ({
  formatRelativeTimeLabel: () => "now",
}));
vi.mock("../usage/UsageLimitsSection", () => ({ resetLabels: () => undefined }));

import { ComposerQuotaChip } from "./ComposerQuotaChip";
import { ComposerQuotaSheet } from "./ComposerQuotaSheet";

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    container,
    render: (view: ComposerQuotaView) =>
      act(() =>
        root.render(
          <>
            <ComposerQuotaChip view={view} onPress={() => {}} />
            <ComposerQuotaSheet visible view={view} onClose={() => {}} />
          </>,
        ),
      ),
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it.each([
  ["unrouted", "This thread has not routed through Magpie yet."],
  ["unconfirmed", "Could not confirm the account last used by this thread."],
  ["unsupported", "This server does not support looking up quota for this thread."],
  ["none", "No quota windows were reported for this instance or model."],
  ["error", "Could not check thread quota. Check your connection and permissions, then try again."],
] as const)("shows the specific %s diagnostic", (reason, message) => {
  using test = fixture();
  test.render({ key: "test", phase: "unavailable", reason });
  expect(test.container.textContent).toContain(message);
});

it("labels even a one-account pool without implying a confirmed thread account", () => {
  using test = fixture();
  const windows = [{ id: "5h", kind: "session", label: "5h", usedPercent: 35 }] as const;
  test.render({
    key: "test",
    phase: "pooled",
    reason: "unconfirmed",
    quota: {
      sourceLabel: "Magpie",
      checkedAt: "2026-12-04T10:00:00.000Z",
      windows,
      accounts: [{ id: "one", key: "one", name: "Account One", windows }],
    },
  });
  expect(test.container.querySelector("button")?.getAttribute("aria-label")).toBe(
    "Subscription pool remaining quota: 5h 65%",
  );
  expect(test.container.textContent).toContain("Subscription pool");
  expect(test.container.textContent).toContain("Account One");
  expect(test.container.textContent).not.toContain("Recently used");
});

it.each(["cleared", "hidden"] as const)("renders no chip or diagnostic in %s", (phase) => {
  using test = fixture();
  test.render({ key: "test", phase });
  expect(test.container.querySelector("button")).toBeNull();
  expect(test.container.textContent).toBe("");
});

it("wires pull-to-refresh and a manual refresh button on the sheet when onRefresh is provided", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const onRefresh = vi.fn();
  const readyView: ComposerQuotaView = {
    key: "test",
    phase: "ready",
    snapshot: {
      status: "ready",
      reason: "none",
      source: "magpie",
      account: { id: "a", label: "miku", recentlyUsed: true },
      checkedAt: "2026-12-06T10:00:00.000Z",
      windows: [{ id: "5h", kind: "session", label: "5h", usedPercent: 20 }],
    },
  };
  try {
    act(() => {
      root.render(
        <ComposerQuotaSheet
          visible
          view={readyView}
          refreshing={false}
          onRefresh={onRefresh}
          onClose={() => {}}
        />,
      );
    });
    const scroll = container.querySelector("[data-always-bounce='true']");
    expect(scroll).not.toBeNull();
    const refreshControl = container.querySelector("[data-refresh-control='true']");
    expect(refreshControl?.getAttribute("data-refreshing")).toBe("false");
    const refreshButton = container.querySelector(
      "button[aria-label='Refresh']",
    ) as HTMLButtonElement | null;
    expect(refreshButton).not.toBeNull();
    expect(refreshButton?.disabled).toBe(false);

    act(() => {
      refreshButton?.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <ComposerQuotaSheet
          visible
          view={readyView}
          refreshing
          onRefresh={onRefresh}
          onClose={() => {}}
        />,
      );
    });
    expect(
      container.querySelector("[data-refresh-control='true']")?.getAttribute("data-refreshing"),
    ).toBe("true");
    expect(
      (container.querySelector("button[aria-label='Refresh']") as HTMLButtonElement | null)
        ?.disabled,
    ).toBe(true);
    expect(container.querySelector("[data-spinner='true']")).not.toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
