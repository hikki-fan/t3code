import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ProviderThreadJson } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";

import {
  magpieThreadIdentity,
  resolveComposerQuota,
  selectMagpieThreadRecord,
} from "./ComposerQuota.ts";

function provider(driver = "codex", endpoint?: string, instanceId = driver) {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready",
    models: [],
    slashCommands: [],
    skills: [],
    checkedAt: "2026-12-04T10:00:00.000Z",
    auth: { status: "authenticated", ...(endpoint ? { endpoint } : {}) },
    usageLimits: {
      checkedAt: "2026-12-04T10:00:00.000Z",
      windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 20 }],
    },
  } satisfies ServerProvider;
}

const decodeProviderThread = Schema.decodeUnknownSync(OrchestrationV2ProviderThreadJson);

function record(
  id: string,
  instanceId: string,
  ordinal: number,
  nativeId: string | null,
  driver = "codex",
  strength = "strong",
) {
  const now = "2026-12-04T10:00:00.000Z";
  return decodeProviderThread({
    id,
    providerInstanceId: instanceId,
    driver,
    lastRunOrdinal: ordinal,
    firstRunOrdinal: 1,
    providerSessionId: "client-session",
    appThreadId: "app-thread",
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId, strength },
    nativeConversationHeadRef: null,
    status: "idle",
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  });
}

describe("ComposerQuota", () => {
  it.effect("uses only native windows for direct providers", () =>
    Effect.gen(function* () {
      const direct = provider();
      const result = yield* resolveComposerQuota(
        { instanceId: direct.instanceId },
        direct,
        [],
        undefined,
      );
      expect(result).toMatchObject({
        source: "native",
        status: "ready",
        account: { recentlyUsed: false },
        windows: [{ usedPercent: 20 }],
      });
    }),
  );

  it.effect("never queries by the app thread id or deprecated client-supplied session id", () =>
    Effect.gen(function* () {
      const routed = provider("codex", "http://127.0.0.1:3425");
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Unexpected outgoing request"));
      try {
        expect(
          yield* resolveComposerQuota({ instanceId: routed.instanceId }, routed, [], undefined),
        ).toMatchObject({ reason: "unrouted" });
        expect(
          yield* resolveComposerQuota(
            {
              instanceId: routed.instanceId,
              threadId: ThreadId.make("app-thread"),
              providerSessionId: "client-session",
            },
            routed,
            [],
            undefined,
          ),
        ).toMatchObject({ reason: "unconfirmed", windows: [] });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    }),
  );

  it("uses active first for the requested instance, otherwise the latest record of that instance", () => {
    const active = record("a", "codex", 1, "native-a");
    const latest = record("b", "codex", 4, "native-b");
    const other = record("other", "alternate", 3, "native-other");
    const records = [latest, other, active];
    expect(selectMagpieThreadRecord(records, active.id, undefined)).toBe(active);
    expect(selectMagpieThreadRecord(records, active.id, active.providerInstanceId)).toBe(active);
    expect(selectMagpieThreadRecord(records, other.id, active.providerInstanceId)).toBe(latest);
    expect(selectMagpieThreadRecord(records, active.id, other.providerInstanceId)).toBe(other);
    expect(selectMagpieThreadRecord(records, null, undefined)).toBeUndefined();
  });

  it("rejects weak, missing, tied conflicting and wrong-driver references", () => {
    const direct = provider();
    expect(magpieThreadIdentity(record("missing", "codex", 2, null), direct)).toBeUndefined();
    expect(
      magpieThreadIdentity(record("weak", "codex", 2, "native", "codex", "weak"), direct),
    ).toBeUndefined();
    const conflicting = [record("a", "codex", 2, "a"), record("b", "codex", 2, "b")];
    expect(selectMagpieThreadRecord(conflicting, null, direct.instanceId)).toBeUndefined();
    expect(
      magpieThreadIdentity(record("b", "codex", 2, "b", "antigravity"), direct),
    ).toBeUndefined();
  });

  it("constructs only strong Codex and hashed bridge session keys", () => {
    expect(magpieThreadIdentity(record("a", "codex", 1, "native-a"), provider())).toEqual({
      session: "native-a",
      provider: "codex",
    });
    expect(
      magpieThreadIdentity(
        record("a", "antigravity", 1, "native-a", "antigravity"),
        provider("antigravity"),
      ),
    ).toEqual({
      session: "t3-agy-c91ab4594aece00076986d18a377dce63c9f85c16984f1f6875f258daae56433",
      provider: "antigravity-bridge",
    });
  });
});
