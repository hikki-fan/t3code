import {
  type ComposerQuotaInput,
  type ComposerQuotaResult,
  type ServerProvider,
  type UsageLimitSourceConfig,
  type UsageLimitSourceSnapshot,
  type UsageLimitSourceSnapshots,
  settingsSecretLiteral,
  UsageLimitSourceConfig as UsageLimitSourceConfigSchema,
} from "@t3tools/contracts";
import {
  findProvider,
  isMagpieRoutedProvider,
  magpieAccountSnapshot,
  matchMagpieServedAccount,
  nativeComposerQuota,
  unavailableComposerQuota,
  type MagpieServedHint,
} from "@t3tools/shared/composerQuota";
import { instanceHubs } from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { resolveSettingsSecrets } from "../secrets/settingsSecretValue.ts";
import * as Settings from "../serverSettings.ts";

const MagpieRouteBody = Schema.Struct({
  route: Schema.optional(Schema.NullOr(Schema.Unknown)),
});

export type MagpieRouteLookup =
  | { readonly kind: "served"; readonly hint: MagpieServedHint }
  | { readonly kind: "unrouted" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "unconfirmed" };

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function collectStrings(record: Record<string, unknown>, keys: readonly string[]): string[] {
  const values: string[] = [];
  for (const key of keys) {
    const value = asString(record[key]);
    if (value !== undefined) values.push(value);
  }
  return values;
}

export function parseMagpieServed(served: unknown): MagpieServedHint {
  if (typeof served === "string") {
    return served.includes("@")
      ? { emails: [served] }
      : { ids: [served], labels: [served] };
  }
  if (served === null || served === undefined || typeof served !== "object") return {};
  const record = served as Record<string, unknown>;
  const emails = collectStrings(record, ["email", "userEmail"]);
  const ids = collectStrings(record, ["id", "accountId", "account", "auth_index", "authIndex"]);
  const labels = collectStrings(record, ["user", "name", "label", "account"]);
  const user = asString(record.user);
  if (user?.includes("@")) emails.push(user);
  return { emails, ids, labels };
}

export function parseMagpieRouteBody(body: unknown): MagpieRouteLookup {
  const decoded = Schema.decodeUnknownOption(MagpieRouteBody)(body);
  if (decoded._tag === "None") return { kind: "unconfirmed" };
  const route = decoded.value.route;
  if (route === undefined || route === null) return { kind: "unrouted" };
  if (typeof route !== "object") return { kind: "unconfirmed" };
  const record = route as Record<string, unknown>;
  const served = record.served;
  if (served === undefined || served === null) return { kind: "unrouted" };
  const hint = parseMagpieServed(served);
  const hasHint =
    (hint.emails?.length ?? 0) > 0 || (hint.ids?.length ?? 0) > 0 || (hint.labels?.length ?? 0) > 0;
  return hasHint ? { kind: "served", hint } : { kind: "unconfirmed" };
}

export function magpieSessionKeys(input: ComposerQuotaInput): string[] {
  const keys: string[] = [];
  if (input.threadId) {
    keys.push(`t3:${input.threadId}:${input.instanceId}`);
    keys.push(String(input.threadId));
  }
  if (input.providerSessionId) keys.push(input.providerSessionId);
  return [...new Set(keys)];
}

export function resolveComposerQuotaSnapshot(input: {
  readonly provider: ServerProvider | undefined;
  readonly sources: UsageLimitSourceSnapshots;
  readonly model: string | null | undefined;
  readonly threadId?: string;
  readonly route: MagpieRouteLookup | { readonly kind: "native" };
}): ComposerQuotaResult {
  const { provider, sources, model, threadId, route } = input;
  if (!provider) return unavailableComposerQuota("native", "none");
  if (!isMagpieRoutedProvider(provider, sources) || route.kind === "native") {
    return nativeComposerQuota(provider, model);
  }
  if (!threadId) return unavailableComposerQuota("magpie", "unrouted");
  if (route.kind === "unsupported") return unavailableComposerQuota("magpie", "unsupported");
  if (route.kind === "unrouted") return unavailableComposerQuota("magpie", "unrouted");
  if (route.kind === "unconfirmed") return unavailableComposerQuota("magpie", "unconfirmed");
  const hubs = instanceHubs(provider, sources);
  const accounts = hubs.flatMap((source) => source.accounts);
  const matched = matchMagpieServedAccount(accounts, route.hint, provider.driver);
  if (!matched) return unavailableComposerQuota("magpie", "unconfirmed");
  const sourceLabel = hubs.find((source) => source.accounts.some((account) => account.id === matched.id))
    ?.label;
  return magpieAccountSnapshot(matched, model, sourceLabel);
}

function routeUrl(source: UsageLimitSourceSnapshot, session: string): URL | null {
  const origin = source.origin ?? source.endpoint;
  if (!origin || !URL.canParse(origin)) return null;
  try {
    const url = new URL("/v1/magpie/route", origin);
    url.searchParams.set("session", session);
    return url;
  } catch {
    return null;
  }
}

export const resolveComposerQuota = Effect.fn("ComposerQuota.resolve")(function* (
  input: ComposerQuotaInput,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
) {
  const provider = findProvider(providers, input.instanceId);
  const model = input.model;
  if (!isMagpieRoutedProvider(provider, sources)) {
    return resolveComposerQuotaSnapshot({
      provider,
      sources,
      model,
      threadId: input.threadId,
      route: { kind: "native" },
    });
  }
  if (!input.threadId) {
    return unavailableComposerQuota("magpie", "unrouted");
  }
  const hubs = provider ? instanceHubs(provider, sources) : [];
  const lookup = yield* lookupMagpieRoute(hubs, magpieSessionKeys(input));
  return resolveComposerQuotaSnapshot({
    provider,
    sources,
    model,
    threadId: input.threadId,
    route: lookup,
  });
});

const lookupMagpieRoute = Effect.fn("ComposerQuota.lookupMagpieRoute")(function* (
  hubs: UsageLimitSourceSnapshots,
  sessions: readonly string[],
) {
  if (sessions.length === 0) return { kind: "unrouted" } satisfies MagpieRouteLookup;
  const cliproxy = hubs.filter((source) => source.kind === "cliproxy");
  if (cliproxy.length === 0) return { kind: "unsupported" } satisfies MagpieRouteLookup;
  let sawUnsupported = false;
  let sawUnconfirmed = false;
  for (const source of cliproxy) {
    for (const session of sessions) {
      const result = yield* queryMagpieRoute(source, session);
      if (result.kind === "served") return result;
      if (result.kind === "unrouted") continue;
      if (result.kind === "unsupported") sawUnsupported = true;
      if (result.kind === "unconfirmed") sawUnconfirmed = true;
    }
  }
  if (sawUnconfirmed) return { kind: "unconfirmed" } satisfies MagpieRouteLookup;
  if (sawUnsupported) return { kind: "unsupported" } satisfies MagpieRouteLookup;
  return { kind: "unrouted" } satisfies MagpieRouteLookup;
});

const queryMagpieRoute = Effect.fn("ComposerQuota.queryMagpieRoute")(function* (
  source: UsageLimitSourceSnapshot,
  session: string,
) {
  const url = routeUrl(source, session);
  if (!url) return { kind: "unsupported" } satisfies MagpieRouteLookup;
  const settings = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const current = yield* settings.getSettings;
  const config = current.usageLimitSources[source.id] as UsageLimitSourceConfig | undefined;
  if (!config) return { kind: "unsupported" } satisfies MagpieRouteLookup;
  const resolved = yield* resolveSettingsSecrets(secrets, UsageLimitSourceConfigSchema, config);
  const managementKey = settingsSecretLiteral(resolved.managementKey);
  const http = yield* HttpClient.HttpClient;
  let request = HttpClientRequest.get(url.toString()).pipe(
    HttpClientRequest.setHeader("Accept", "application/json"),
  );
  if (managementKey) {
    request = request.pipe(HttpClientRequest.setHeader("Authorization", `Bearer ${managementKey}`));
  }
  const result = yield* http
    .execute(request)
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout("5 seconds"),
      Effect.result,
    );
  if (result._tag === "Failure") return { kind: "unconfirmed" } satisfies MagpieRouteLookup;
  const response = result.success;
  if (response.status === 404 || response.status === 405) {
    return { kind: "unsupported" } satisfies MagpieRouteLookup;
  }
  if (response.status < 200 || response.status >= 300) {
    return { kind: "unconfirmed" } satisfies MagpieRouteLookup;
  }
  const body = yield* response.json.pipe(Effect.result);
  if (body._tag === "Failure") return { kind: "unconfirmed" } satisfies MagpieRouteLookup;
  return parseMagpieRouteBody(body.success);
});
