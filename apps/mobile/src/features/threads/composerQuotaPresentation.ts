import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { msg } from "gt-react-native";

import {
  compactQuotaParts,
  formatCompactQuotaParts,
  type CompactQuotaPeriod,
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

export function formatComposerQuotaLine(
  windows: readonly ServerProviderUsageWindow[],
  resolve: MessageResolver,
): string {
  return formatCompactQuotaParts(compactQuotaParts(windows), (period) => {
    const message = composerQuotaPeriodMessage(period);
    return typeof message === "string" ? message : resolve(message);
  });
}
