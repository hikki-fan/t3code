import type { ComposerQuotaInput } from "@t3tools/contracts/composerQuota";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { currentSession, requestInSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentCommand } from "./runtime.ts";

const modernTag = WS_METHODS.serverGetComposerQuota;
const legacyTag = WS_METHODS.serverGetMagpieThreadQuota;
type Method = typeof modernTag | typeof legacyTag;
type Support = "unknown" | "supported" | "missing";
interface Probe {
  support: Support;
  pending?: Deferred.Deferred<void>;
}
const supportBySession = new WeakMap<RpcSession, Map<Method, Probe>>();

function isMissingMethod(cause: Cause.Cause<unknown>, tag: Method): boolean {
  const message = `Unknown request tag: ${tag}`;
  return (
    cause.reasons.length > 0 &&
    cause.reasons.every((reason) => {
      if (!Cause.isDieReason(reason)) return false;
      const defect = reason.defect;
      if (defect === message) return true;
      if (typeof defect !== "object" || defect === null) return false;
      if ("message" in defect && defect.message === message) return true;
      return (
        "code" in defect && defect.code === -32601 && "method" in defect && defect.method === tag
      );
    })
  );
}

export function probeComposerQuotaMethod<A, E, R>(
  session: RpcSession,
  tag: Method,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<
  { readonly kind: "missing" } | { readonly kind: "response"; readonly value: A },
  E,
  R
> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      let methods = supportBySession.get(session);
      if (!methods) supportBySession.set(session, (methods = new Map()));
      let probe = methods.get(tag);
      if (!probe) methods.set(tag, (probe = { support: "unknown" }));
      if (probe.pending) yield* restore(Deferred.await(probe.pending));
      if (probe.support === "missing") return { kind: "missing" } as const;
      if (probe.pending) return yield* restore(probeComposerQuotaMethod(session, tag, request));
      const pending = probe.support === "unknown" ? Deferred.makeUnsafe<void>() : undefined;
      if (pending) probe.pending = pending;
      const exit = yield* Effect.exit(restore(request));
      if (Exit.isSuccess(exit)) probe.support = "supported";
      else if (isMissingMethod(exit.cause, tag)) probe.support = "missing";
      if (pending) {
        delete probe.pending;
        yield* Deferred.succeed(pending, undefined);
      }
      if (Exit.isSuccess(exit)) return { kind: "response", value: exit.value } as const;
      if (isMissingMethod(exit.cause, tag)) return { kind: "missing" } as const;
      return yield* Effect.failCause(exit.cause);
    }),
  );
}

export type ComposerQuotaQuery = Omit<ComposerQuotaInput, "threadId" | "providerSessionId"> & {
  readonly threadId: ThreadId;
  readonly composerQuotaSupported: boolean;
};

export const queryComposerQuota = Effect.fn("ComposerQuota.query")(function* (
  input: ComposerQuotaQuery,
) {
  const session = yield* currentSession();
  const { threadId, instanceId, model } = input;
  if (input.composerQuotaSupported) {
    const modern = yield* probeComposerQuotaMethod(
      session,
      modernTag,
      requestInSession(session, modernTag, {
        threadId,
        instanceId,
        ...(model === undefined ? {} : { model }),
      }).pipe(Effect.timeout("15 seconds")),
    );
    if (modern.kind === "response") return { kind: "modern", quota: modern.value } as const;
  }
  const legacy = yield* probeComposerQuotaMethod(
    session,
    legacyTag,
    requestInSession(session, legacyTag, {
      threadId,
      instanceId,
    }).pipe(Effect.timeout("15 seconds")),
  );
  return legacy.kind === "missing"
    ? legacy
    : ({ kind: "legacy", quota: legacy.value.quota } as const);
});

export function createComposerQuotaCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentCommand(runtime, {
    label: "environment-data:server:composer-quota",
    execute: queryComposerQuota,
  });
}
