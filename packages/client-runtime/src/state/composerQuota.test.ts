import type { ComposerQuotaInput, ComposerQuotaResult } from "@t3tools/contracts/composerQuota";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { describe, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";

import type { RpcSession } from "../rpc/session.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import { probeComposerQuotaMethod, queryComposerQuota } from "./composerQuota.ts";

const legacy = WS_METHODS.serverGetMagpieThreadQuota;
const modern = WS_METHODS.serverGetComposerQuota;
function session(client: Record<string, unknown> = {}): RpcSession {
  return {
    client: client as WsRpcProtocolClient,
    initialConfig: Effect.never,
    subscribeServerConfig: () => Stream.never,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

it.effect.each(["modern", "legacy", "fallback", "defect"] as const)(
  "selects the expected RPC for %s",
  (mode) =>
    Effect.gen(function* () {
      const modernCall = vi.fn((_input: ComposerQuotaInput) => {
        if (mode === "fallback") return Effect.die(`Unknown request tag: ${modern}`);
        if (mode === "defect") return Effect.die("Invalid schema");
        return Effect.succeed({
          status: "unavailable",
          source: "magpie",
          reason: "unconfirmed",
          windows: [],
        } satisfies ComposerQuotaResult);
      });
      const legacyCall = vi.fn((_input: Parameters<WsRpcProtocolClient[typeof legacy]>[0]) =>
        Effect.succeed({ quota: null }),
      );
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: new PrimaryConnectionTarget({
          environmentId: EnvironmentId.make("quota"),
          label: "Quota test",
          httpBaseUrl: "http://localhost",
          wsBaseUrl: "ws://localhost",
        }),
        state: yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(
          Option.some(session({ [modern]: modernCall, [legacy]: legacyCall })),
        ),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const threadId = ThreadId.make("thread");
      const instanceId = ProviderInstanceId.make("codex");
      const outcome = yield* queryComposerQuota({
        threadId,
        instanceId,
        model: "gpt-5",
        composerQuotaSupported: mode !== "legacy",
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.exit,
      );
      expect(outcome._tag).toBe(mode === "defect" ? "Failure" : "Success");
      expect(modernCall).toHaveBeenCalledTimes(mode === "legacy" ? 0 : 1);
      expect(legacyCall).toHaveBeenCalledTimes(mode === "legacy" || mode === "fallback" ? 1 : 0);
      if (mode === "legacy" || mode === "fallback")
        expect(legacyCall).toHaveBeenCalledWith({ threadId, instanceId });
    }),
);

describe("composer quota method support", () => {
  it.effect("caches exact missing defects only for the same method and session", () =>
    Effect.gen(function* () {
      const current = session();
      const error = Effect.die(`Unknown request tag: ${legacy}`);
      const response = Effect.succeed({ quota: null });
      expect(yield* probeComposerQuotaMethod(current, legacy, error)).toEqual({
        kind: "missing",
      });
      expect(yield* probeComposerQuotaMethod(current, legacy, response)).toEqual({
        kind: "missing",
      });
      expect(yield* probeComposerQuotaMethod(current, modern, response)).toEqual({
        kind: "response",
        value: { quota: null },
      });
      expect(yield* probeComposerQuotaMethod(session(), legacy, response)).toEqual({
        kind: "response",
        value: { quota: null },
      });
    }),
  );

  it.effect("shares method support during concurrent first calls but not their results", () =>
    Effect.gen(function* () {
      const current = session();
      const calls = vi.fn();

      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const a = yield* Effect.forkScoped(
        probeComposerQuotaMethod(
          current,
          legacy,
          Effect.gen(function* () {
            calls("a");
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return "a";
          }),
        ),
      );
      yield* Deferred.await(started);
      const b = yield* Effect.forkScoped(
        probeComposerQuotaMethod(
          current,
          legacy,
          Effect.sync(() => {
            calls("b");
            return "b";
          }),
        ),
      );
      yield* Effect.yieldNow;
      expect(calls.mock.calls).toEqual([["a"]]);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(a)).toEqual({ kind: "response", value: "a" });
      expect(yield* Fiber.join(b)).toEqual({ kind: "response", value: "b" });
    }),
  );

  it.effect(
    "does not negative-cache typed failures, other tag defects, timeouts or cancellation",
    () =>
      Effect.gen(function* () {
        const current = session();
        const request = <A, E>(effect: Effect.Effect<A, E>) =>
          probeComposerQuotaMethod(current, legacy, effect);
        const recovery = () => Effect.sync(() => ({ quota: null }));
        for (const failure of [
          Effect.fail({ _tag: "EnvironmentScopeRequiredError" }),
          Effect.die(`Unknown request tag: ${modern}`),
          Effect.die(new Error("Schema decoding failed")),
          Effect.never.pipe(Effect.timeout("0 millis")),
          Effect.interrupt,
        ]) {
          expect((yield* Effect.exit(request(failure)))._tag).toBe("Failure");
          expect(yield* request(recovery())).toMatchObject({ kind: "response" });
        }
      }),
  );

  it.effect("keeps polling after a supported null response", () =>
    Effect.gen(function* () {
      const current = session();
      const fetch = vi
        .fn()
        .mockReturnValueOnce({ quota: null })
        .mockReturnValueOnce({ quota: { account: "a" } });
      const run = () => probeComposerQuotaMethod(current, legacy, Effect.sync(fetch));
      expect(yield* run()).toEqual({ kind: "response", value: { quota: null } });
      expect(yield* run()).toEqual({ kind: "response", value: { quota: { account: "a" } } });
      expect(fetch).toHaveBeenCalledTimes(2);
    }),
  );
});
