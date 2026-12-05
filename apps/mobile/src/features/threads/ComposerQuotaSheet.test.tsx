import type { InstanceCooldownPresentation } from "@t3tools/shared/providerFailurePresentation";
import type { ComposerQuotaView } from "@t3tools/shared/composerQuota";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0, useDeadlinePassed: () => false }));
vi.mock("../../lib/time", () => ({ relativeTime: () => "now" }));
vi.mock("../usage/UsageLimitsSection", () => ({ resetLabels: () => undefined }));

import { ComposerQuotaChip } from "./ComposerQuotaChip";
import { ComposerQuotaSheet } from "./ComposerQuotaSheet";

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    container,
    render: (view: ComposerQuotaView, cooldown?: InstanceCooldownPresentation) =>
      act(() =>
        root.render(
          <>
            <ComposerQuotaChip view={view} {...(cooldown ? { cooldown } : {})} onPress={() => {}} />
            <ComposerQuotaSheet
              visible
              view={view}
              {...(cooldown ? { cooldown } : {})}
              switchActions={cooldown ? <button type="button">Test switch</button> : null}
              onClose={() => {}}
            />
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

it("renders observed cooldown and its actions when provider quota is hidden", () => {
  using test = fixture();
  test.render(
    { key: "test", phase: "hidden" },
    {
      phase: "cooldown",
      reason: "individual_quota",
      observedAtMs: null,
      resetAtMs: null,
      reportedDurationMs: 3_600_000,
    },
  );
  expect(test.container.querySelector('button[aria-label="Quota cooldown"]')).not.toBeNull();
  expect(test.container.textContent).toContain(
    "Provider reported about 1h 0m. Recovery time unknown.",
  );
  expect(test.container.textContent).toContain("Test switch");
});
