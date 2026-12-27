import { describe, expect, it } from "vite-plus/test";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";

import {
  classifyComposerQuotaProvider,
  applyComposerQuotaKeyChange,
  applyComposerQuotaResult,
  compactQuotaParts,
  compactQuotaViewLabel,
  composerQuotaKey,
  defaultEnglishPeriodLabel,
  formatCompactQuotaParts,
  resolveMagpiePoolSources,
  resolvePooledSourceQuota,
  nativeComposerQuota,
  windowsForSelectedModel,
} from "./composerQuota.ts";
import { effectiveUsageWindowsForAccount, remainingPercent } from "./usageLimits.ts";

function window(
  partial: Partial<ServerProviderUsageWindow> &
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">,
): ServerProviderUsageWindow {
  return partial;
}

function provider(input: {
  readonly instanceId?: string;
  readonly driver?: string;
  readonly authType?: ServerProvider["auth"]["type"];
  readonly endpoint?: string;
  readonly email?: string;
  readonly windows?: ServerProviderUsageWindow[];
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId ?? "codex"),
    driver: ProviderDriverKind.make(input.driver ?? "codex"),
    displayName: "Codex",
    enabled: true,
    status: "ready",
    installed: true,
    version: "1",
    checkedAt: "2026-12-04T10:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    auth: {
      status: "authenticated",
      ...(input.authType ? { type: input.authType } : {}),
      ...(input.email ? { email: input.email } : {}),
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    },
    ...(input.windows
      ? {
          usageLimits: {
            checkedAt: "2026-12-04T10:00:00.000Z",
            windows: input.windows,
          },
        }
      : {}),
  } satisfies ServerProvider;
}

function hubAccount(input: {
  readonly id: string;
  readonly email?: string;
  readonly driver?: UsageLimitSourceAccount["driver"];
  readonly windows?: ServerProviderUsageWindow[];
}): UsageLimitSourceAccount {
  return {
    id: input.id,
    driver: ProviderDriverKind.make(input.driver ?? "codex"),
    ...(input.email ? { email: input.email } : {}),
    usageLimits: {
      checkedAt: "2026-12-04T10:00:00.000Z",
      windows: input.windows ?? [
        window({
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 30,
          windowDurationMins: 300,
        }),
      ],
    },
  };
}

describe("compact quota formatting", () => {
  it("shows remaining percent and only returned windows", () => {
    const parts = compactQuotaParts([
      window({
        id: "primary",
        kind: "session",
        label: "Session",
        usedPercent: 30,
        windowDurationMins: 300,
      }),
      window({ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 40 }),
    ]);
    expect(
      parts.map((part) => [defaultEnglishPeriodLabel(part.period), part.remainingPercent]),
    ).toEqual([
      ["5h", 70],
      ["This week", 60],
    ]);
    expect(formatCompactQuotaParts(parts, defaultEnglishPeriodLabel)).toBe(
      "5h 70% · This week 60%",
    );
    expect(remainingPercent(parts[0]!.window)).toBe(70);
  });

  it("does not invent a period the provider omitted", () => {
    const parts = compactQuotaParts([
      window({ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 10 }),
    ]);
    expect(formatCompactQuotaParts(parts, defaultEnglishPeriodLabel)).toBe("This week 90%");
    expect(
      parts.some((part) => part.period.kind === "hours" || part.period.kind === "session"),
    ).toBe(false);
  });
});

describe("clear-on-switch", () => {
  const firstKey = composerQuotaKey("thread-a", "codex", "gpt-5");
  const switchedInstance = composerQuotaKey("thread-a", "antigravity", "gemini-3");
  const switchedThread = composerQuotaKey("thread-b", "codex", "gpt-5");

  it("clears previous numbers immediately when the provider or thread changes", () => {
    const ready = applyComposerQuotaResult(
      { key: firstKey, phase: "cleared" },
      firstKey,
      nativeComposerQuota(
        provider({
          windows: [
            window({
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 10,
              windowDurationMins: 300,
            }),
          ],
        }),
        "gpt-5",
      ),
    );
    expect(compactQuotaViewLabel(ready)).toBe("5h 90%");

    const clearedInstance = applyComposerQuotaKeyChange(ready, switchedInstance);
    expect(clearedInstance).toEqual({ key: switchedInstance, phase: "cleared" });
    expect(compactQuotaViewLabel(clearedInstance)).toBeNull();

    const clearedThread = applyComposerQuotaKeyChange(ready, switchedThread);
    expect(clearedThread.phase).toBe("cleared");
    expect(compactQuotaViewLabel(clearedThread)).toBeNull();
  });

  it("ignores a stale result from the previous provider or thread", () => {
    const view = applyComposerQuotaKeyChange(
      {
        key: firstKey,
        phase: "ready",
        snapshot: nativeComposerQuota(
          provider({
            windows: [
              window({
                id: "primary",
                kind: "session",
                label: "Session",
                usedPercent: 10,
                windowDurationMins: 300,
              }),
            ],
          }),
          "gpt-5",
        ),
      },
      switchedInstance,
    );
    const stale = applyComposerQuotaResult(
      view,
      firstKey,
      nativeComposerQuota(
        provider({
          windows: [
            window({
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 90,
              windowDurationMins: 300,
            }),
          ],
        }),
        "gpt-5",
      ),
    );
    expect(stale).toEqual(view);
    expect(compactQuotaViewLabel(stale)).toBeNull();
  });
});

describe("Antigravity pool selection", () => {
  const gemini = window({ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 20 });
  const thirdParty = window({
    id: "3p-weekly",
    kind: "weekly",
    label: "Claude & GPT",
    usedPercent: 80,
  });
  const windows = [gemini, thirdParty];

  it("selects the Gemini pool for Gemini models", () => {
    expect(
      windowsForSelectedModel("antigravity", "gemini-3-pro", windows).map((item) => item.id),
    ).toEqual(["gemini-weekly"]);
  });

  it("selects the Claude & GPT pool for Claude or GPT models", () => {
    expect(
      windowsForSelectedModel("antigravity", "gpt-4o", windows).map((item) => item.id),
    ).toEqual(["3p-weekly"]);
  });
});

describe("quota routing and pooling", () => {
  const endpoint = "http://127.0.0.1:3425/";
  const sources: UsageLimitSourceSnapshots = [
    {
      id: UsageLimitSourceId.make("magpie-subscriptions"),
      kind: "cliproxy",
      label: "Magpie",
      origin: "http://127.0.0.1:3774",
      checkedAt: "2026-12-04T10:00:00.000Z",
      accounts: [
        { ...hubAccount({ id: "alice.json" }), plan: "ChatGPT Plus Subscription" },
        {
          ...hubAccount({
            id: "bob.json",
            windows: [window({ id: "primary", kind: "session", label: "5h", usedPercent: 90 })],
          }),
          plan: "ChatGPT Pro 100 Subscription",
        },
      ],
    },
  ];
  it("recognizes 3425 without a snapshot and binds only the named adapter", () => {
    const routed = provider({ endpoint });
    expect(classifyComposerQuotaProvider(routed, [])).toBe("magpie");
    expect(resolveMagpiePoolSources(routed, sources)).toEqual(sources);
    const gateway: ServerProvider = { ...routed, auth: { status: "unknown", endpoint } };
    expect(classifyComposerQuotaProvider(gateway, [])).toBe("magpie");
    expect(resolveMagpiePoolSources(gateway, sources)).toEqual(sources);
    for (const other of [
      { ...gateway, enabled: false },
      { ...gateway, auth: { status: "unauthenticated", endpoint } },
      { ...gateway, auth: { status: "unknown", endpoint: `${endpoint}other` } },
      { ...gateway, auth: { status: "unknown", endpoint: "https://example.invalid" } },
    ] satisfies ServerProvider[]) {
      expect(classifyComposerQuotaProvider(other, sources)).toBe("hidden");
      expect(resolveMagpiePoolSources(other, sources)).toEqual([]);
    }
    expect(
      resolveMagpiePoolSources(routed, [{ ...sources[0]!, id: UsageLimitSourceId.make("other") }]),
    ).toEqual([]);
    expect(
      classifyComposerQuotaProvider(provider({ endpoint: "http://127.0.0.1:34250" }), []),
    ).toBe("hidden");
  });
  it("keeps OAuth native, Gemini API keys probeable, and agents without usage hidden", () => {
    const limits = [
      window({ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 20 }),
    ];
    for (const authType of ["oauth-personal", "oauth-business"] as const) {
      const native = provider({ endpoint, driver: "antigravity", authType, windows: limits });
      expect(classifyComposerQuotaProvider(native, sources)).toBe("native");
      expect(resolveMagpiePoolSources(native, sources)).toEqual([]);
    }
    const candidate = provider({ driver: "antigravity", authType: "gemini-api-key" });
    expect(classifyComposerQuotaProvider(candidate, sources)).toBe("bridge");
    expect(resolveMagpiePoolSources(candidate, sources)).toEqual([]);
    expect(classifyComposerQuotaProvider(provider({ driver: "acpRegistry" }), sources)).toBe(
      "hidden",
    );
  });
  it("weights reported Codex plans while retaining per-account data", () => {
    const pool = resolvePooledSourceQuota(
      sources,
      ProviderDriverKind.make("codex"),
      "gpt-5",
      Date.parse(sources[0]!.checkedAt),
    );
    expect(pool?.windows[0]?.usedPercent).toBe(80);
    expect(pool?.accounts).toMatchObject([
      { name: "alice", windows: [{ usedPercent: 30 }] },
      { name: "bob", windows: [{ usedPercent: 90 }] },
    ]);
    expect(pool?.accounts[0]).not.toHaveProperty("recentlyUsed");
  });
  it("adds the blocked 5h only for the corresponding modern Antigravity family", () => {
    const weekly = window({
      id: "gemini-weekly",
      kind: "weekly",
      label: "Gemini · Weekly",
      usedPercent: 100,
      resetsAt: "2026-12-05T00:00:00.000Z",
    });
    const third = window({ id: "3p-5h", kind: "session", label: "Claude & GPT", usedPercent: 0 });
    const native = (windows: ServerProviderUsageWindow[], model = "gemini-3") =>
      nativeComposerQuota(provider({ driver: "antigravity", windows }), model);
    const blocked = native([weekly, third]);
    expect(
      formatCompactQuotaParts(compactQuotaParts(blocked.windows), defaultEnglishPeriodLabel),
    ).toBe("5h 0% · This week 0%");
    expect(blocked.windows.find((item) => item.id === "gemini-5h")?.resetsAt).toBe(weekly.resetsAt);
    expect(native([weekly, third], "claude-opus").windows).toEqual([third]);
    expect(native([weekly]).windows).toEqual([weekly]);
    const legacy = { ...third, id: "gemini-quota", label: "Gemini" };
    expect(native([weekly, third, legacy]).windows).toEqual([weekly, legacy]);
  });
  it("includes the synthesized blocked Gemini window in both pool detail and aggregate", () => {
    const driver = ProviderDriverKind.make("antigravity");
    const checkedAt = sources[0]!.checkedAt;
    const resetsAt = "2026-12-05T00:00:00.000Z";
    const gemini = window({
      id: "gemini-5h",
      kind: "session",
      label: "Gemini · 5-hour",
      usedPercent: 0,
    });
    const weekly = window({
      id: "gemini-weekly",
      kind: "weekly",
      label: "Gemini · Weekly",
      usedPercent: 100,
      resetsAt,
    });
    const pool = resolvePooledSourceQuota(
      [
        {
          ...sources[0]!,
          accounts: [
            { id: "blocked", driver, usageLimits: { checkedAt, windows: [weekly] } },
            { id: "available", driver, usageLimits: { checkedAt, windows: [gemini] } },
          ],
        },
      ],
      driver,
      "gemini-4",
      Date.parse(checkedAt),
    );
    expect(pool?.windows.find((entry) => entry.kind === "session")).toMatchObject({
      usedPercent: 50,
      resetsAt,
    });
    expect(pool?.accounts[0]?.windows.find((entry) => entry.kind === "session")).toMatchObject({
      usedPercent: 100,
      resetsAt,
    });
  });

  it("limits tier replacement to shared Gemini windows of the same kind", () => {
    const weekly = window({
      id: "gemini-weekly",
      kind: "weekly",
      label: "Gemini",
      usedPercent: 30,
    });
    const shared = window({ id: "gemini-5h", kind: "session", label: "Gemini", usedPercent: 40 });
    const argon = { ...shared, id: "gemini-4-argon-5h" };
    const carbon = { ...shared, id: "gemini-carbon-5h" };
    expect(
      windowsForSelectedModel("antigravity", "Gemini-Pro-Orchestrator-G1-Pro", [
        weekly,
        shared,
        argon,
        carbon,
      ]),
    ).toEqual([weekly, argon]);
    expect(
      windowsForSelectedModel("antigravity", "Gemini-Pro-Orchestrator", [
        weekly,
        shared,
        argon,
        carbon,
      ]),
    ).toEqual([weekly, carbon]);
    expect(windowsForSelectedModel("antigravity", " ", [weekly, shared, argon, carbon])).toEqual(
      [],
    );
  });
  it("filters Cursor, OpenCode and case-insensitive explicit model/provider IDs", () => {
    const make = (id: string) => window({ id, kind: "session", label: id, usedPercent: 0 });
    const cursor = [make("autoPercentUsed"), make("apiPercentUsed"), make("totalPercentUsed")];
    expect(windowsForSelectedModel("cursor", "AUTO", cursor)).toEqual([cursor[0]]);
    expect(windowsForSelectedModel("cursor", "claude-sonnet", cursor)).toEqual([cursor[1]]);
    expect(windowsForSelectedModel("cursor", null, cursor)).toEqual([cursor[2]]);
    const go = { ...make("go_month"), providerIds: ["OpenCode-Go"], modelIds: ["opencode-go/GLM"] };
    expect(windowsForSelectedModel("opencode", "OPENCODE-GO/glm", [go])).toEqual([go]);
    expect(windowsForSelectedModel("opencode", "other/glm", [go])).toEqual([]);
  });
  it("isolates environment and draft keys and avoids delimiter collisions", () => {
    const key = composerQuotaKey("thread::id", "instance", "model", "env", false);
    expect(key).not.toBe(composerQuotaKey("thread::id", "instance", "model", "other", false));
    expect(key).not.toBe(composerQuotaKey("thread::id", "instance", "model", "env", true));
    expect(key).not.toBe(composerQuotaKey("thread", "id::instance", "model", "env", false));
  });
  it("synthesizes 0% 5-hour for Magpie Antigravity weekly exhaustion windows without touching other pools", () => {
    const checkedAt = "2026-12-04T10:00:00.000Z";
    const resetsAt = "2026-12-08T00:00:00.000Z";
    const magpieWindows = [
      window({
        id: "Gemini · 7 days",
        kind: "weekly",
        label: "Gemini · 7 days",
        usedPercent: 100,
        resetsAt,
      }),
      window({
        id: "Claude & GPT · 7 days",
        kind: "weekly",
        label: "Claude & GPT · 7 days",
        usedPercent: 0,
      }),
      window({
        id: "Claude & GPT · 5 hours",
        kind: "session",
        label: "Claude & GPT · 5 hours",
        usedPercent: 0,
      }),
    ];
    const effective = effectiveUsageWindowsForAccount(
      ProviderDriverKind.make("antigravity"),
      { checkedAt, windows: magpieWindows },
      Date.parse(checkedAt),
    );
    const geminiWindows = windowsForSelectedModel("antigravity", "gemini-3", effective);
    expect(
      formatCompactQuotaParts(compactQuotaParts(geminiWindows), defaultEnglishPeriodLabel),
    ).toBe("5h 0% · This week 0%");
    expect(geminiWindows.find((item) => item.kind === "session")?.resetsAt).toBe(resetsAt);
    const claudeWindows = windowsForSelectedModel("antigravity", "claude-opus", effective);
    expect(
      formatCompactQuotaParts(compactQuotaParts(claudeWindows), defaultEnglishPeriodLabel),
    ).toBe("5h 100% · This week 100%");
  });
});
