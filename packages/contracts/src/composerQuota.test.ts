import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { ComposerQuotaInput, ComposerQuotaResult } from "./composerQuota.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const decodeInput = Schema.decodeUnknownSync(ComposerQuotaInput);
const decodeResult = Schema.decodeUnknownSync(ComposerQuotaResult);

it("registers both quota methods and preserves the older modern wire shape", () => {
  expect(WsRpcGroup.requests.has(WS_METHODS.serverGetComposerQuota)).toBe(true);
  expect(WsRpcGroup.requests.has(WS_METHODS.serverGetMagpieThreadQuota)).toBe(true);
  expect(decodeInput({ instanceId: "codex", providerSessionId: "ignored" })).toEqual({
    instanceId: "codex",
    providerSessionId: "ignored",
  });
  const unavailable = {
    status: "unavailable",
    source: "magpie",
    reason: "unconfirmed",
    windows: [],
  };
  expect(decodeResult(unavailable)).toEqual(unavailable);
  const routedAt = "2026-12-04T10:00:00.000Z";
  expect(decodeResult({ ...unavailable, routedAt })).toEqual({ ...unavailable, routedAt });
  expect(() => decodeResult({ ...unavailable, source: "pooled" })).toThrow();
});
