import { describe, expect, it } from "vitest";
import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";

import {
  magpieSessionKeys,
  parseMagpieRouteBody,
  parseMagpieServed,
  resolveComposerQuotaSnapshot,
} from "./ComposerQuota.ts";

function window(
  partial: Partial<ServerProviderUsageWindow> &
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">,
): ServerProviderUsageWindow {
  return partial;
}

function provider(endpoint?: string): ServerProvider {
  return {
    instanceId: "codex" as ProviderInstanceId,
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    state: "ready",
    models: [],
    slashCommands: [],
    skills: [],
    auth: {
      status: "authenticated",
      email: "direct@example.com",
      ...(endpoint ? { endpoint } : {}),
    },
    usageLimits: {
      checkedAt: "2026-12-04T10:00:00.000Z",
      windows: [
        window({
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 20,
          windowDurationMins: 300,
        }),
      ],
    },
  } as ServerProvider;
}

function account(id: string, email: string, usedPercent: number): UsageLimitSourceAccount {
  return {
    id,
    driver: "codex",
    email,
    usageLimits: {
      checkedAt: "2026-12-04T10:05:00.000Z",
      windows: [
        window({
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent,
          windowDurationMins: 300,
        }),
      ],
    },
  };
}

const sources: UsageLimitSourceSnapshots = [
  {
    id: "hub" as UsageLimitSourceSnapshots[number]["id"],
    kind: "cliproxy",
    label: "Magpie",
    origin: "http://127.0.0.1:3425",
    checkedAt: "2026-12-04T10:05:00.000Z",
    accounts: [account("alice.json", "alice@example.com", 30), account("bob.json", "bob@example.com", 90)],
  },
];

describe("parseMagpieRouteBody", () => {
  it("treats a missing route as unrouted", () => {
    expect(parseMagpieRouteBody({ route: null })).toEqual({ kind: "unrouted" });
    expect(parseMagpieRouteBody({})).toEqual({ kind: "unrouted" });
  });

  it("reads a served email from the route", () => {
    expect(parseMagpieRouteBody({ route: { served: "alice@example.com" } })).toEqual({
      kind: "served",
      hint: { emails: ["alice@example.com"] },
    });
    expect(parseMagpieServed({ email: "alice@example.com", id: "alice.json" })).toEqual({
      emails: ["alice@example.com"],
      ids: ["alice.json"],
      labels: [],
    });
  });
});

describe("resolveComposerQuotaSnapshot", () => {
  it("uses native windows for a direct provider", () => {
    const result = resolveComposerQuotaSnapshot({
      provider: provider(),
      sources,
      model: "gpt-5",
      route: { kind: "native" },
    });
    expect(result.status).toBe("ready");
    expect(result.source).toBe("native");
    expect(result.account?.recentlyUsed).toBe(false);
    expect(result.windows[0]?.usedPercent).toBe(20);
  });

  it("returns unrouted for a new Magpie session without a confirmed account", () => {
    expect(
      resolveComposerQuotaSnapshot({
        provider: provider("http://127.0.0.1:3425"),
        sources,
        model: "gpt-5",
        route: { kind: "unrouted" },
      }).reason,
    ).toBe("unrouted");
  });

  it("never borrows another Magpie account when the served identity is not unique", () => {
    const result = resolveComposerQuotaSnapshot({
      provider: provider("http://127.0.0.1:3425"),
      sources,
      model: "gpt-5",
      threadId: "thread-1",
      route: { kind: "served", hint: {} },
    });
    expect(result.status).toBe("unavailable");
    expect(result.reason).toBe("unconfirmed");
    expect(result.windows).toEqual([]);
  });

  it("returns only the uniquely served Magpie account, labeled recently used", () => {
    const result = resolveComposerQuotaSnapshot({
      provider: provider("http://127.0.0.1:3425"),
      sources,
      model: "gpt-5",
      threadId: "thread-1",
      route: { kind: "served", hint: { emails: ["alice@example.com"] } },
    });
    expect(result.status).toBe("ready");
    expect(result.source).toBe("magpie");
    expect(result.account?.email).toBe("alice@example.com");
    expect(result.account?.recentlyUsed).toBe(true);
    expect(result.windows[0]?.usedPercent).toBe(30);
  });

  it("marks a missing Magpie route API as unsupported", () => {
    expect(
      resolveComposerQuotaSnapshot({
        provider: provider("http://127.0.0.1:3425"),
        sources,
        model: "gpt-5",
        threadId: "thread-1",
        route: { kind: "unsupported" },
      }).reason,
    ).toBe("unsupported");
  });
});

describe("magpieSessionKeys", () => {
  it("includes the thread and instance, then any provider session", () => {
    expect(
      magpieSessionKeys({
        threadId: "thread-1" as never,
        instanceId: "codex" as ProviderInstanceId,
        providerSessionId: "sess-1",
      }),
    ).toEqual(["t3:thread-1:codex", "thread-1", "sess-1"]);
  });
});
