import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  request: vi.fn(),
  refresh: vi.fn(),
  event: { current: (_state: string) => {} },
}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, handler: (state: string) => void) => {
      state.event.current = handler;
      return { remove: vi.fn() };
    },
  },
}));
vi.mock("../../state/server", () => ({ queryThreadComposerQuota: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.request }));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../usage/usageLimitsRefresh", async () => {
  const { refreshUsageLimits } = await import("@t3tools/client-runtime/state/usage");
  return {
    refreshEnvironmentLimits: (
      _registry: unknown,
      environmentId: EnvironmentId,
      options?: { automatic?: boolean },
    ) => refreshUsageLimits(environmentId, async () => state.refresh(), options?.automatic),
  };
});

import { useComposerQuota } from "./useComposerQuota";

const routed = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  checkedAt: "2026-12-04T10:00:00.000Z",
  status: "ready",
  installed: true,
  enabled: true,
  version: "1",
  models: [],
  slashCommands: [],
  skills: [],
  auth: { status: "authenticated", endpoint: "http://127.0.0.1:3425" },
} satisfies ServerProvider;

const response = (account: string) => ({
  _tag: "Success",
  value: {
    kind: "legacy",
    quota: {
      account,
      checkedAt: routed.checkedAt,
      routedAt: routed.checkedAt,
      windows: [{ id: "5h", kind: "session", label: "5h", usedPercent: 20 }],
    },
  },
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  type Input = Parameters<typeof useComposerQuota>[0];
  type Result = ReturnType<typeof useComposerQuota>;
  const seen: Result["view"][] = [];
  const refreshingStates: boolean[] = [];
  let latestRefresh: Result["refresh"] = async () => {};
  const root = createRoot(document.createElement("div"));
  function Probe(input: Input) {
    const { view, refreshing, refresh } = useComposerQuota(input);
    latestRefresh = refresh;
    useLayoutEffect(() => {
      seen.push(view);
      refreshingStates.push(refreshing);
    });
    return null;
  }
  const render = (overrides: Partial<Input> = {}) =>
    act(async () =>
      root.render(
        <Probe
          environmentId={EnvironmentId.make("quota-mobile-test")}
          threadId={ThreadId.make("thread")}
          isDraft={false}
          instanceId={routed.instanceId}
          model="gpt-5"
          providers={[routed]}
          sources={[]}
          connected
          configReady
          composerQuotaSupported
          latestRunMarker="run-a"
          detailOpen={false}
          {...overrides}
        />,
      ),
    );
  return {
    render,
    latest: () => seen.at(-1),
    latestRefreshing: () => refreshingStates.at(-1),
    refresh: () => latestRefresh(),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

afterEach(() => {
  state.request.mockReset();
  state.refresh.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("rechecks the thread every 30s only in the foreground while usage refresh is cooled down for 5 minutes", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 4) });
  state.request.mockResolvedValue(response("account"));
  state.refresh.mockResolvedValue(undefined);
  using test = fixture();
  await test.render({ detailOpen: true });
  expect(state.request).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 11; i++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
  expect(state.request).toHaveBeenCalledTimes(12);
  expect(state.refresh).toHaveBeenCalledTimes(2);
  act(() => state.event.current("background"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(state.request).toHaveBeenCalledTimes(12);
});

it("does not interrupt a slow request on ticks and ignores its stale result after a same-key newer run", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 4) });
  const older = Promise.withResolvers<ReturnType<typeof response>>();
  state.request.mockReturnValueOnce(older.promise).mockResolvedValue(response("current"));
  using test = fixture();
  await test.render({ detailOpen: true });
  const signal = state.request.mock.calls[0]?.[1].signal as AbortSignal;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(signal.aborted).toBe(false);
  expect(state.request).toHaveBeenCalledTimes(1);
  await test.render({ detailOpen: true, latestRunMarker: "run-b" });
  expect(signal.aborted).toBe(true);
  expect(test.latest()).toMatchObject({
    phase: "ready",
    snapshot: { account: { label: "current" } },
  });
  await act(async () => older.resolve(response("stale")));
  expect(test.latest()).toMatchObject({
    phase: "ready",
    snapshot: { account: { label: "current" } },
  });
});

it("hides an ACP Registry instance without limits and never calls a quota RPC", async () => {
  using test = fixture();
  await test.render({ providers: [{ ...routed, driver: ProviderDriverKind.make("acpRegistry") }] });
  expect(test.latest()).toMatchObject({ phase: "hidden" });
  expect(state.request).not.toHaveBeenCalled();
});

it("recovers instead of staying cleared when closing the sheet while the initial load is still in flight", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof response>>();
  state.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response("recovered"));
  using test = fixture();
  await test.render({ detailOpen: true });
  const firstSignal = state.request.mock.calls[0]?.[1].signal as AbortSignal;
  await test.render({ detailOpen: false });
  expect(firstSignal.aborted).toBe(true);
  expect(state.request).toHaveBeenCalledTimes(2);
  expect(test.latest()).toMatchObject({
    phase: "ready",
    snapshot: { account: { label: "recovered" } },
  });
  await act(async () => pending.resolve(response("stale")));
});

it("normalizes Magpie Antigravity legacy RPC windows before model filtering", async () => {
  const resetsAt = "2026-12-08T00:00:00.000Z";
  const bridge = {
    ...routed,
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    auth: { status: "authenticated" as const, type: "gemini-api-key" as const },
  } satisfies ServerProvider;
  state.request.mockResolvedValue({
    _tag: "Success",
    value: {
      kind: "legacy",
      quota: {
        account: "miku",
        checkedAt: routed.checkedAt,
        routedAt: routed.checkedAt,
        windows: [
          {
            id: "Gemini · 7 days",
            kind: "weekly",
            label: "Gemini · 7 days",
            usedPercent: 100,
            resetsAt,
          },
          {
            id: "Claude & GPT · 5 hours",
            kind: "session",
            label: "Claude & GPT · 5 hours",
            usedPercent: 0,
          },
        ],
      },
    },
  });
  using test = fixture();
  await test.render({
    instanceId: bridge.instanceId,
    model: "gemini-3-pro",
    providers: [bridge],
  });
  expect(test.latest()).toMatchObject({
    phase: "ready",
    snapshot: {
      account: { label: "miku", recentlyUsed: true },
      windows: [
        { id: "Gemini · 7 days", kind: "weekly", usedPercent: 100, resetsAt },
        { id: "Gemini · 5 hours", kind: "session", usedPercent: 100, resetsAt },
      ],
    },
  });
});

it("bypasses automatic 5-minute cooldown and re-queries Magpie on manual refresh", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 5) });
  const deferredRefresh = Promise.withResolvers<void>();
  state.request
    .mockResolvedValueOnce(response("first"))
    .mockResolvedValueOnce(response("first"))
    .mockResolvedValueOnce(response("updated"));
  state.refresh.mockReturnValueOnce(undefined).mockReturnValueOnce(deferredRefresh.promise);

  using test = fixture();
  await test.render({
    environmentId: EnvironmentId.make("quota-manual-refresh-magpie"),
    detailOpen: true,
  });

  // Trigger automatic poll inside cooldown (does not invoke state.refresh yet because first automatic refresh happens on interval).
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(state.refresh).toHaveBeenCalledTimes(1);
  expect(state.request).toHaveBeenCalledTimes(2);

  let refreshPromise!: Promise<void>;
  await act(async () => {
    refreshPromise = test.refresh();
    await Promise.resolve();
  });
  expect(test.latestRefreshing()).toBe(true);
  expect(state.refresh).toHaveBeenCalledTimes(2);

  await act(async () => {
    deferredRefresh.resolve();
    await refreshPromise;
  });

  expect(test.latestRefreshing()).toBe(false);
  expect(state.request).toHaveBeenCalledTimes(3);
  expect(test.latest()).toMatchObject({
    phase: "ready",
    snapshot: { account: { label: "updated" } },
  });
});

it("refreshes native provider usage limits without calling the thread quota RPC", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 6) });
  const nativeProvider = {
    ...routed,
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    usageLimits: {
      checkedAt: routed.checkedAt,
      windows: [{ id: "5h", kind: "session" as const, label: "5h", usedPercent: 12 }],
    },
  } satisfies ServerProvider;
  state.refresh.mockResolvedValue(undefined);

  using test = fixture();
  await test.render({
    environmentId: EnvironmentId.make("quota-manual-refresh-native"),
    instanceId: nativeProvider.instanceId,
    model: "claude-sonnet-4-5",
    providers: [nativeProvider],
    detailOpen: true,
  });
  expect(state.request).not.toHaveBeenCalled();

  await act(async () => {
    await test.refresh();
  });
  expect(state.refresh).toHaveBeenCalledTimes(1);
  expect(state.request).not.toHaveBeenCalled();
  expect(test.latestRefreshing()).toBe(false);
});
