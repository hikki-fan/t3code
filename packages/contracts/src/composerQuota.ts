import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ServerProviderUsageWindow } from "./providerUsageLimits.ts";

export const ComposerQuotaReason = Schema.Literals([
  "unrouted",
  "unconfirmed",
  "unsupported",
  "none",
]);
export type ComposerQuotaReason = typeof ComposerQuotaReason.Type;

export const ComposerQuotaSource = Schema.Literals(["native", "magpie"]);
export type ComposerQuotaSource = typeof ComposerQuotaSource.Type;

export const ComposerQuotaAccount = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  email: Schema.optional(TrimmedNonEmptyString),
  plan: Schema.optional(TrimmedNonEmptyString),
  recentlyUsed: Schema.Boolean,
});
export type ComposerQuotaAccount = typeof ComposerQuotaAccount.Type;

export const ComposerQuotaInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  instanceId: ProviderInstanceId,
  model: Schema.optional(Schema.String),
  /** @deprecated Ignored by the server; use the thread’s stored provider reference. */
  providerSessionId: Schema.optional(TrimmedNonEmptyString),
});
export type ComposerQuotaInput = typeof ComposerQuotaInput.Type;

export const ComposerQuotaResult = Schema.Struct({
  status: Schema.Literals(["ready", "unavailable"]),
  reason: Schema.optional(ComposerQuotaReason),
  source: ComposerQuotaSource,
  account: Schema.optional(ComposerQuotaAccount),
  windows: Schema.Array(ServerProviderUsageWindow),
  checkedAt: Schema.optional(IsoDateTime),
  routedAt: Schema.optional(IsoDateTime),
});
export type ComposerQuotaResult = typeof ComposerQuotaResult.Type;
