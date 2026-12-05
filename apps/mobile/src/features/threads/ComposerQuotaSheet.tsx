import type { InstanceCooldownPresentation } from "@t3tools/shared/providerFailurePresentation";
import { ProviderCooldownTime } from "./ProviderFailureDetails";
import type { ComposerQuotaView } from "@t3tools/shared/composerQuota";
import { compactQuotaParts } from "@t3tools/shared/composerQuota";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { relativeTime } from "../../lib/time";
import { useNowMinuteMs } from "../../lib/clock";
import {
  composerQuotaPeriodMessage,
  composerQuotaReasonMessage,
  formatComposerQuotaLine,
} from "./composerQuotaPresentation";
import { resetLabels } from "../usage/UsageLimitsSection";

export function ComposerQuotaSheet(props: {
  readonly view: ComposerQuotaView;
  readonly cooldown?: InstanceCooldownPresentation;
  readonly switchActions?: React.ReactNode;
  readonly visible: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const now = useNowMinuteMs(props.visible);
  const { view } = props;
  const cooldown = props.cooldown?.phase === "cooldown" ? props.cooldown : null;
  if (!props.visible || (view.phase === "hidden" && cooldown === null)) return null;
  const snapshot = view.phase === "ready" ? view.snapshot : undefined;
  const pool = view.phase === "pooled" ? view.quota : undefined;
  const checkedAt = snapshot?.checkedAt ?? pool?.checkedAt;
  const account = snapshot?.account;
  return (
    <Sheet title={gt`Quota`} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 16,
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        {cooldown ? (
          <View className="gap-1">
            <Text className="text-base text-foreground">
              {cooldown.reason === "rate_limited" ? gt`Rate limited` : gt`Quota cooldown`}
            </Text>
            <Text className="text-sm text-foreground-muted">
              <ProviderCooldownTime {...cooldown} />
            </Text>
            {props.switchActions}
          </View>
        ) : null}
        {account ? (
          <View className="gap-1">
            <Text className="text-xs text-foreground-muted">
              <T>Account</T>
            </Text>
            <Text className="text-base text-foreground">{account.label}</Text>
            {account.plan ? (
              <Text className="text-sm text-foreground-muted">{account.plan}</Text>
            ) : null}
            {account.recentlyUsed ? (
              <Text className="text-xs text-foreground-muted">
                <T>Recently used</T>
              </Text>
            ) : null}
          </View>
        ) : null}
        {pool ? (
          <View className="gap-1">
            <Text className="text-xs text-foreground-muted">
              <T>Subscription pool</T>
            </Text>
            <Text className="text-base text-foreground">{pool.sourceLabel}</Text>
          </View>
        ) : null}
        {view.phase === "unavailable" || view.phase === "pooled" ? (
          <Text className="text-sm text-foreground-secondary">
            {resolve(composerQuotaReasonMessage(view.reason))}
          </Text>
        ) : null}
        <QuotaWindows windows={snapshot?.windows ?? pool?.windows ?? []} now={now} />
        {checkedAt ? (
          <Text className="text-xs text-foreground-muted">{gt`Updated ${{ when: relativeTime(checkedAt, now, resolve) }}`}</Text>
        ) : null}
        {pool?.accounts.map((entry) => (
          <View key={entry.key} className="gap-1">
            <Text className="text-base text-foreground">{entry.name}</Text>
            <Text className="text-sm text-foreground-muted">
              {formatComposerQuotaLine(entry.windows, resolve)}
            </Text>
          </View>
        ))}
      </ScrollView>
    </Sheet>
  );
}

function QuotaWindows(props: {
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly now: number;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return compactQuotaParts(props.windows).map((part) => {
    const period = composerQuotaPeriodMessage(part.period);
    const periodLabel = typeof period === "string" ? period : resolve(period);
    const reset = resetLabels(part.window, props.now, resolve);
    const remaining = String(part.remainingPercent);
    const used = String(100 - part.remainingPercent);
    return (
      <View key={part.window.id} className="gap-1">
        <Text className="text-base text-foreground">{periodLabel}</Text>
        <Text className="text-sm text-foreground-secondary">{gt`${{ remaining }}% left · ${{ used }}% used`}</Text>
        {reset ? <Text className="text-sm text-foreground-muted">{reset.full}</Text> : null}
      </View>
    );
  });
}
