import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_IOS_PERSONAL_TEAM: process.env.T3CODE_IOS_PERSONAL_TEAM,
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: process.env.T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID,
    T3CODE_IOS_TROLLSTORE_WIDGETS: process.env.T3CODE_IOS_TROLLSTORE_WIDGETS,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(
  variant: string | undefined,
  envOverrides: Record<string, string | undefined> = {},
) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  for (const [key, value] of Object.entries(envOverrides)) {
    vi.stubEnv(key, value);
  }
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("omits widgets for personal-team builds unless T3CODE_IOS_TROLLSTORE_WIDGETS=1", async () => {
  const withoutWidgets = await loadConfig("production", {
    T3CODE_IOS_PERSONAL_TEAM: "1",
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "com.hikkifan.t3code",
    T3CODE_IOS_TROLLSTORE_WIDGETS: undefined,
  });
  expect(withoutWidgets.ios?.bundleIdentifier).toBe("com.hikkifan.t3code");
  expect(withoutWidgets.extra?.iosPersonalTeamBuild).toBe(true);
  expect(withoutWidgets.extra?.iosLocalLiveActivities).toBe(false);
  expect(
    withoutWidgets.plugins?.some((plugin) => Array.isArray(plugin) && plugin[0] === "expo-widgets"),
  ).toBe(false);
  expect(withoutWidgets.plugins).toContainEqual([
    "./plugins/withoutIosPersonalTeamCapabilities.cjs",
    { keepAppGroups: false },
  ]);

  const withWidgets = await loadConfig("production", {
    T3CODE_IOS_PERSONAL_TEAM: "1",
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "com.hikkifan.t3code",
    T3CODE_IOS_TROLLSTORE_WIDGETS: "1",
  });
  expect(withWidgets.ios?.bundleIdentifier).toBe("com.hikkifan.t3code");
  expect(withWidgets.extra?.iosPersonalTeamBuild).toBe(true);
  expect(withWidgets.extra?.iosLocalLiveActivities).toBe(true);
  const logoIndex = withWidgets.plugins?.indexOf("./plugins/withWidgetLogoAsset.cjs") ?? -1;
  const widgetsIndex =
    withWidgets.plugins?.findIndex(
      (plugin) => Array.isArray(plugin) && plugin[0] === "expo-widgets",
    ) ?? -1;
  expect(logoIndex).toBeGreaterThanOrEqual(0);
  expect(widgetsIndex).toBeGreaterThan(logoIndex);
  const widgetsEntry = withWidgets.plugins?.[widgetsIndex] as [string, Record<string, unknown>];
  expect(widgetsEntry[1]).toMatchObject({
    bundleIdentifier: "com.hikkifan.t3code.widgets",
    groupIdentifier: "group.com.hikkifan.t3code",
    enablePushNotifications: false,
    frequentUpdates: true,
  });
  expect(withWidgets.plugins).toContainEqual([
    "./plugins/withoutIosPersonalTeamCapabilities.cjs",
    { keepAppGroups: true },
  ]);
});
