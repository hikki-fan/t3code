import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { msg } from "gt-react-native";

import {
  compactQuotaParts,
  formatCompactQuotaParts,
  type CompactQuotaPeriod,
  type ComposerQuotaView,
} from "@t3tools/shared/composerQuota";
import { type MessageResolver } from "../../i18n/messages";

export function composerQuotaPeriodMessage(period: CompactQuotaPeriod) {
  switch (period.kind) {
    case "hours":
      return msg`${{ hours: String(period.hours) }}h`;
    case "minutes":
      return msg`${{ minutes: String(period.minutes) }}m`;
    case "week":
      return msg("This week");
    case "month":
      return msg("This month");
    case "session":
      return msg("Session");
    case "other":
      return period.label;
  }
}

export function composerQuotaReasonMessage(
  reason: Extract<ComposerQuotaView, { phase: "unavailable" }>["reason"],
) {
  switch (reason) {
    case "unrouted":
      return msg("This thread has not routed through Magpie yet.");
    case "unconfirmed":
      return msg("Could not confirm the account last used by this thread.");
    case "unsupported":
      return msg("This server does not support looking up quota for this thread.");
    case "none":
      return msg("No quota windows were reported for this instance or model.");
    case "error":
      return msg(
        "Could not check thread quota. Check your connection and permissions, then try again.",
      );
  }
}

export function formatComposerQuotaLine(
  windows: readonly ServerProviderUsageWindow[],
  resolve: MessageResolver,
): string {
  return formatCompactQuotaParts(compactQuotaParts(windows), (period) => {
    const message = composerQuotaPeriodMessage(period);
    return typeof message === "string" ? message : resolve(message);
  });
}
