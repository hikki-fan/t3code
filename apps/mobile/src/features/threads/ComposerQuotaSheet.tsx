import type { ComposerQuotaSnapshot, ComposerQuotaView } from "@t3tools/shared/composerQuota";
import { compactQuotaParts } from "@t3tools/shared/composerQuota";
import { T, msg, useGT, useMessages } from "gt-react-native";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { relativeTime } from "../../lib/time";
import { composerQuotaPeriodMessage } from "./composerQuotaPresentation";
import { resetLabels } from "../usage/UsageLimitsSection";

export function ComposerQuotaSheet(props: {
  readonly view: ComposerQuotaView;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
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
        {props.view.phase === "ready" ? (
          <QuotaDetails snapshot={props.view.snapshot} />
        ) : props.view.phase === "unavailable" ? (
          <Text className="font-sans text-sm text-foreground-secondary">
            <T>Quota unavailable</T>
          </Text>
        ) : (
          <Text className="font-sans text-sm text-foreground-secondary">
            <T>Loading…</T>
          </Text>
        )}
      </ScrollView>
    </Sheet>
  );
}

function QuotaDetails(props: { readonly snapshot: ComposerQuotaSnapshot }) {
  const resolve = useMessages();
  const now = Date.now();
  const account = props.snapshot.account;
  const parts = compactQuotaParts(props.snapshot.windows);
  return (
    <View className="gap-4">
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
      {parts.map((part) => {
        const period = composerQuotaPeriodMessage(part.period);
        const periodLabel = typeof period === "string" ? period : resolve(period);
        const reset = resetLabels(part.window, now, resolve);
        return (
          <View key={part.window.id} className="gap-1">
            <Text className="text-base text-foreground">
              {periodLabel} {part.remainingPercent}%
            </Text>
            {reset ? (
              <Text className="text-sm text-foreground-muted">{reset.full}</Text>
            ) : null}
          </View>
        );
      })}
      {props.snapshot.checkedAt ? (
        <Text className="text-xs text-foreground-muted">
          {resolve(msg`Updated ${{ when: relativeTime(props.snapshot.checkedAt, now, resolve) }}`)}
        </Text>
      ) : null}
    </View>
  );
}
