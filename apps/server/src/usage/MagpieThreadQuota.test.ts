// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fixture exercises the production Node file reader.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fixture paths for the production Node reader.
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  lookupMagpieThreadQuota,
  magpieRoute,
  readMagpieThreadQuota,
} from "./MagpieThreadQuota.ts";

const now = "2026-12-04T10:00:00.000Z";
function route(provider = "codex", session = "strong-native", who = "account-a") {
  return {
    provider,
    session,
    agent: provider === "codex" ? "codex" : "google-genai-sdk",
    status: 200,
    time: now,
    served: "a-model-not-an-account",
    tries: [{ id: provider, status: 200 }],
    order: [{ id: provider, kind: "account", who }],
  };
}

let configDir: string;
beforeEach(async () => {
  configDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-magpie-quota-"));
  await NodeFSP.mkdir(NodePath.join(configDir, "routing"));
  const quota = { readAt: now, windows: [{ name: "5 hours", used: 25 }] };
  await NodeFSP.writeFile(
    NodePath.join(configDir, "quotas.json"),
    JSON.stringify({
      "codex/account-a": { quota: { ...quota, alias: "Codex A" } },
      "antigravity-bridge/account-a": { quota: { ...quota, alias: "Bridge A" } },
    }),
  );
});
afterEach(async () => {
  await NodeFSP.rm(configDir, { recursive: true, force: true });
});

describe("local Magpie quota", () => {
  it("reads exact Codex identity from JSONL and ignores served model names and raw app thread IDs", async () => {
    await NodeFSP.writeFile(
      NodePath.join(configDir, "routing", "2026-12-04.jsonl"),
      [route(), route("codex", "app-thread", "other")]
        .map((entry) => JSON.stringify(entry))
        .join("\n"),
    );
    expect(await readMagpieThreadQuota(configDir, "strong-native")).toMatchObject({
      account: "Codex A",
      checkedAt: now,
      routedAt: now,
      windows: [{ kind: "session", usedPercent: 25 }],
    });
    expect(await readMagpieThreadQuota(configDir, "strong")).toBeNull();
    expect(await readMagpieThreadQuota(configDir, "app-thread")).toBeNull();
  });

  it("reads gzipped Antigravity bridge records and scopes the snapshot to the full provider/account key", async () => {
    const session = `t3-agy-${"a".repeat(64)}`;
    await NodeFSP.writeFile(
      NodePath.join(configDir, "routing", "2026-12-04.jsonl.gz"),
      NodeZlib.gzipSync(JSON.stringify(route("antigravity-bridge", session))),
    );
    expect(await readMagpieThreadQuota(configDir, session, "antigravity-bridge")).toMatchObject({
      account: "Bridge A",
    });
    expect(await readMagpieThreadQuota(configDir, session, "codex")).toBeNull();
  });

  it("does not reuse older successes after a bad latest try, ambiguous route, or missing snapshot", async () => {
    const good = route();
    const corruptRoutes = [
      { ...good, tries: [...good.tries, { id: "codex", status: 500 }] },
      { ...good, order: [...good.order, ...good.order] },
      { ...good, order: [{ id: "codex", kind: "alias", who: "account-a" }] },
      route("codex", good.session, "missing"),
    ];
    await NodeFSP.writeFile(
      NodePath.join(configDir, "routing", "2026-12-03.jsonl"),
      JSON.stringify(good),
    );
    for (const latest of corruptRoutes) {
      await NodeFSP.writeFile(
        NodePath.join(configDir, "routing", "2026-12-04.jsonl"),
        JSON.stringify(latest),
      );
      expect(await lookupMagpieThreadQuota(configDir, good.session)).toEqual({
        kind: "unconfirmed",
      });
    }
  });

  it("distinguishes disk errors from no route, while the legacy RPC reports null", async () => {
    expect(await lookupMagpieThreadQuota(configDir, "strong-native")).toEqual({ kind: "unrouted" });
    await NodeFSP.writeFile(
      NodePath.join(configDir, "routing", "2026-12-04.jsonl.gz"),
      "not a gzip archive",
    );
    await expect(lookupMagpieThreadQuota(configDir, "strong-native")).rejects.toThrow();
    expect(await readMagpieThreadQuota(configDir, "strong-native")).toBeNull();
  });

  it("checks exact provider, agent, session, and HTTP status and tolerates malformed lines", () => {
    const good = route();
    const wrong = [
      { ...good, status: 500 },
      { ...good, agent: "unknown" },
      { ...good, provider: "other" },
      { ...good, session: "prefix-strong-native" },
    ];
    expect(
      magpieRoute(
        ["{broken", ...wrong.map((entry) => JSON.stringify(entry))].join("\n"),
        good.session,
      ),
    ).toBeNull();
  });
});
