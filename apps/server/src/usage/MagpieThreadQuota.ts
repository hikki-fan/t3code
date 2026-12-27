import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Read-only integration with the local Magpie state.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Standard paths for the local Magpie state.
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeZlib from "node:zlib";

const MAX_ROUTE_BYTES = 24 * 1024 * 1024;
const ROUTE_FILENAME = /^\d{4}-\d{2}-\d{2}\.jsonl(?:\.gz)?$/;
type Json = Record<string, unknown>;
export type MagpieQuotaProvider = "codex" | "antigravity-bridge";

function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function json(value: string): Json {
  try {
    return record(JSON.parse(value));
  } catch {
    return {};
  }
}

function iso(value: unknown) {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  // @effect-diagnostics-next-line globalDate:off -- Normalize an explicit on-disk timestamp.
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

export function magpieRoute(
  routing: string,
  session: string,
  provider: MagpieQuotaProvider = "codex",
) {
  const agent = provider === "codex" ? "codex" : "google-genai-sdk";
  let end = routing.length;
  while (end > 0) {
    const start = routing.lastIndexOf("\n", end - 1);
    const line = routing.slice(start + 1, end);
    end = start;
    if (!line.includes(session)) continue;
    const route = json(line);
    if (
      route.session !== session ||
      route.agent !== agent ||
      route.provider !== provider ||
      route.status !== 200
    )
      continue;
    const lastTry = record(Array.isArray(route.tries) ? route.tries.at(-1) : undefined);
    const tryId = lastTry.status === 200 ? lastTry.id : undefined;
    const prefix = `${provider}@`;
    const matches = Array.isArray(route.order)
      ? route.order
          .map(record)
          .filter(
            (target) =>
              typeof tryId === "string" && target.id === tryId && target.kind === "account",
          )
      : [];
    const who = matches.length === 1 ? matches[0]?.who : undefined;
    const account =
      typeof who === "string" &&
      typeof tryId === "string" &&
      (tryId === provider ||
        (tryId.startsWith(prefix) &&
          tryId.slice(prefix.length).trim().toLowerCase() === who.trim().toLowerCase()))
        ? who.trim()
        : "";
    const routedAt = iso(route.time);
    return { account, routedAt };
  }
  return null;
}

function quotaWindow(value: unknown): ServerProviderUsageWindow | null {
  const { name, used, resetsAt } = record(value);
  if (
    typeof name !== "string" ||
    !name.trim() ||
    typeof used !== "number" ||
    !Number.isFinite(used) ||
    used < 0 ||
    used > 100
  )
    return null;
  const label = name.trim();
  const kind = /(?:5 hours|5h|session)/i.test(label)
    ? "session"
    : /(?:7 days|7d|weekly)/i.test(label)
      ? "weekly"
      : "other";
  const reset = iso(resetsAt);
  return { id: label, label, kind, usedPercent: used, ...(reset ? { resetsAt: reset } : {}) };
}

function magpieQuotaForAccount(
  snapshot: Json,
  account: string,
  provider: MagpieQuotaProvider = "codex",
) {
  const matches = Object.entries(snapshot).filter(
    ([id]) => id.toLowerCase() === `${provider}/${account.toLowerCase()}`,
  );
  const entry = record(matches.length === 1 ? matches[0]?.[1] : undefined);
  const quota = record(entry.quota);
  const checkedAt = iso(quota.readAt) ?? iso(entry.at);
  if (!checkedAt || !Array.isArray(quota.windows)) return null;
  const windows = quota.windows.flatMap((window) => {
    const parsed = quotaWindow(window);
    return parsed ? [parsed] : [];
  });
  if (windows.length === 0) return null;
  const alias = typeof quota.alias === "string" ? quota.alias.trim() : "";
  return { account: alias || account, checkedAt, windows };
}

async function readRoutingTail(path: string) {
  const file = await NodeFSP.open(path, "r");
  try {
    const { size } = await file.stat();
    if (path.endsWith(".gz")) {
      if (size > MAX_ROUTE_BYTES) throw new Error("Magpie routing archive exceeds the read limit");
      return NodeZlib.gunzipSync(await file.readFile(), {
        maxOutputLength: MAX_ROUTE_BYTES,
      }).toString();
    }
    const start = Math.max(size - MAX_ROUTE_BYTES, 0);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8", 0, bytesRead);
    const newline = text.indexOf("\n");
    return start === 0 ? text : newline === -1 ? "" : text.slice(newline + 1);
  } finally {
    await file.close();
  }
}

export function localMagpieConfigDir() {
  const base =
    process.env.CODEX_MAGPIE_DIR || NodePath.join(NodeOS.homedir(), ".local/share/codex-magpie");
  return NodePath.join(base, "config/magpie");
}

export async function lookupMagpieThreadQuota(
  configDir: string,
  session: string,
  provider: MagpieQuotaProvider = "codex",
) {
  const routingPath = NodePath.join(configDir, "routing");
  const files = await NodeFSP.readdir(routingPath).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  for (const file of files
    .filter((name) => ROUTE_FILENAME.test(name))
    .sort()
    .reverse()
    .slice(0, 3)) {
    const route = magpieRoute(
      await readRoutingTail(NodePath.join(routingPath, file)),
      session,
      provider,
    );
    if (!route) continue;
    if (!route.account || !route.routedAt) return { kind: "unconfirmed" } as const;
    const raw = await NodeFSP.readFile(NodePath.join(configDir, "quotas.json"), "utf8").catch(
      (error: unknown) => {
        if (isMissing(error)) return undefined;
        throw error;
      },
    );
    const quota =
      raw === undefined
        ? null
        : magpieQuotaForAccount(record(JSON.parse(raw)), route.account, provider);
    return quota
      ? ({ kind: "confirmed", quota: { ...quota, routedAt: route.routedAt } } as const)
      : ({ kind: "unconfirmed" } as const);
  }
  return { kind: "unrouted" } as const;
}

function isMissing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export async function readMagpieThreadQuota(
  configDir: string,
  session: string,
  provider: MagpieQuotaProvider = "codex",
) {
  const result = await lookupMagpieThreadQuota(configDir, session, provider).catch(() => null);
  return result?.kind === "confirmed" ? result.quota : null;
}
