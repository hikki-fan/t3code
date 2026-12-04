import { describe, expect, it } from "vitest";
import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";

import {
  antigravityPoolMatchesModel,
  applyComposerQuotaKeyChange,
  applyComposerQuotaResult,
  compactQuotaParts,
  compactQuotaViewLabel,
  composerQuotaKey,
  defaultEnglishPeriodLabel,
  formatCompactQuotaParts,
  isMagpieRoutedProvider,
  matchMagpieServedAccount,
  nativeComposerQuota,
  windowsForSelectedModel,
} from "./composerQuota.ts";
import { remainingPercent } from "./usageLimits.ts";

function window(partial: Partial<ServerProviderUsageWindow> & Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">): ServerProviderUsageWindow {
  return partial;
}

function provider(input: {
  readonly instanceId?: string;
  readonly driver?: ServerProvider["driver"];
  readonly endpoint?: string;
  readonly email?: string;
  readonly windows?: ServerProviderUsageWindow[];
}): ServerProvider {
  return {
    instanceId: (input.instanceId ?? "codex") as ProviderInstanceId,
    driver: input.driver ?? "codex",
    displayName: "Codex",
    enabled: true,
    state: "ready",
    models: [],
    slashCommands: [],
    skills: [],
    auth: {
      status: "authenticated",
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
  } as ServerProvider;
}

function hubAccount(input: {
  readonly id: string;
  readonly email?: string;
  readonly driver?: UsageLimitSourceAccount["driver"];
  readonly windows?: ServerProviderUsageWindow[];
}): UsageLimitSourceAccount {
  return {
    id: input.id,
    driver: input.driver ?? "codex",
    ...(input.email ? { email: input.email } : {}),
    usageLimits: {
      checkedAt: "2026-12-04T10:00:00.000Z",
      windows: input.windows ?? [
        window({ id: "primary", kind: "session", label: "Session", usedPercent: 30, windowDurationMins: 300 }),
      ],
    },
  };
}

describe("compact quota formatting", () => {
  it("shows remaining percent and only returned windows", () => {
    const parts = compactQuotaParts([
      window({ id: "primary", kind: "session", label: "Session", usedPercent: 30, windowDurationMins: 300 }),
      window({ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 40 }),
    ]);
    expect(parts.map((part) => [defaultEnglishPeriodLabel(part.period), part.remainingPercent])).toEqual([
      ["5h", 70],
      ["This week", 60],
    ]);
    expect(formatCompactQuotaParts(parts, defaultEnglishPeriodLabel)).toBe("5h 70% · This week 60%");
    expect(remainingPercent(parts[0]!.window)).toBe(70);
  });

  it("does not invent a period the provider omitted", () => {
    const parts = compactQuotaParts([
      window({ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 10 }),
    ]);
    expect(formatCompactQuotaParts(parts, defaultEnglishPeriodLabel)).toBe("This week 90%");
    expect(parts.some((part) => part.period.kind === "hours" || part.period.kind === "session")).toBe(
      false,
    );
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
            window({ id: "primary", kind: "session", label: "Session", usedPercent: 10, windowDurationMins: 300 }),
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
      { key: firstKey, phase: "ready", snapshot: nativeComposerQuota(provider({ windows: [window({ id: "primary", kind: "session", label: "Session", usedPercent: 10, windowDurationMins: 300 })] }), "gpt-5") },
      switchedInstance,
    );
    const stale = applyComposerQuotaResult(
      view,
      firstKey,
      nativeComposerQuota(
        provider({
          windows: [
            window({ id: "primary", kind: "session", label: "Session", usedPercent: 90, windowDurationMins: 300 }),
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
  const thirdParty = window({ id: "3p-weekly", kind: "weekly", label: "Claude & GPT", usedPercent: 80 });
  const windows = [gemini, thirdParty];

  it("selects the Gemini pool for Gemini models", () => {
    expect(antigravityPoolMatchesModel("gemini-weekly", "gemini-3-pro")).toBe(true);
    expect(antigravityPoolMatchesModel("3p-weekly", "gemini-3-pro")).toBe(false);
    expect(windowsForSelectedModel("antigravity", "gemini-3-pro", windows).map((item) => item.id)).toEqual([
      "gemini-weekly",
    ]);
  });

  it("selects the Claude & GPT pool for Claude or GPT models", () => {
    expect(antigravityPoolMatchesModel("3p-weekly", "claude-opus-4-5")).toBe(true);
    expect(antigravityPoolMatchesModel("gemini-weekly", "claude-opus-4-5")).toBe(false);
    expect(windowsForSelectedModel("antigravity", "gpt-4o", windows).map((item) => item.id)).toEqual([
      "3p-weekly",
    ]);
  });
});

describe("Magpie last-success account", () => {
  const alice = hubAccount({ id: "alice.json", email: "alice@example.com", windows: [window({ id: "primary", kind: "session", label: "Session", usedPercent: 30, windowDurationMins: 300 })] });
  const bob = hubAccount({ id: "bob.json", email: "bob@example.com", windows: [window({ id: "primary", kind: "session", label: "Session", usedPercent: 90, windowDurationMins: 300 })] });

  it("binds only the uniquely served account", () => {
    const matched = matchMagpieServedAccount([alice, bob], { emails: ["alice@example.com"] }, "codex");
    expect(matched?.id).toBe("alice.json");
  });

  it("does not borrow another account when the served identity is missing or ambiguous", () => {
    expect(matchMagpieServedAccount([alice, bob], {}, "codex")).toBeNull();
    expect(matchMagpieServedAccount([alice], {}, "codex")).toBeNull();
    expect(
      matchMagpieServedAccount([alice, bob], { emails: ["alice@example.com", "bob@example.com"] }, "codex"),
    ).toBeNull();
    expect(matchMagpieServedAccount([alice, bob], { emails: ["other@example.com"] }, "codex")).toBeNull();
  });

  it("treats an unrouted or unconfirmed Magpie session as unavailable", () => {
    const key = composerQuotaKey(null, "codex", "gpt-5");
    const unrouted = applyComposerQuotaResult(
      { key, phase: "cleared" },
      key,
      { status: "unavailable", reason: "unrouted", source: "magpie", windows: [] },
    );
    expect(compactQuotaViewLabel(unrouted)).toBe("—");
    const unsupported = applyComposerQuotaResult(
      { key, phase: "cleared" },
      key,
      { status: "unavailable", reason: "unsupported", source: "magpie", windows: [] },
    );
    expect(compactQuotaViewLabel(unsupported)).toBe("—");
  });
});

describe("direct vs Magpie routing", () => {
  const sources: UsageLimitSourceSnapshots = [
    {
      id: "hub" as UsageLimitSourceSnapshots[number]["id"],
      kind: "cliproxy",
      label: "Magpie",
      origin: "http://127.0.0.1:3425",
      checkedAt: "2026-12-04T10:00:00.000Z",
      accounts: [hubAccount({ id: "alice.json", email: "alice@example.com" })],
    },
  ];

  it("uses native limits only when the instance is not sent through a hub", () => {
    const direct = provider({
      windows: [window({ id: "primary", kind: "session", label: "Session", usedPercent: 25, windowDurationMins: 300 })],
    });
    expect(isMagpieRoutedProvider(direct, sources)).toBe(false);
    expect(nativeComposerQuota(direct, "gpt-5").windows[0]?.usedPercent).toBe(25);
  });

  it("treats Codex or Antigravity instances whose endpoint matches a hub as Magpie-routed", () => {
    const routed = provider({ endpoint: "http://127.0.0.1:3425" });
    expect(isMagpieRoutedProvider(routed, sources)).toBe(true);
    expect(isMagpieRoutedProvider(provider({ driver: "claudeAgent", endpoint: "http://127.0.0.1:3425" }), sources)).toBe(
      false,
    );
  });
});
