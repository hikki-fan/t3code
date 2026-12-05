import type { InstanceCooldownPresentation } from "@t3tools/shared/providerFailurePresentation";
import { useDeadlinePassed } from "../../lib/clock";
import { ProviderCooldownTime } from "./ProviderFailureDetails";
import type { ComposerQuotaView } from "@t3tools/shared/composerQuota";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { formatComposerQuotaLine } from "./composerQuotaPresentation";

export function ComposerQuotaChip(props: {
  readonly view: ComposerQuotaView;
  readonly cooldown?: InstanceCooldownPresentation;
  readonly size?: "regular" | "large";
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { view } = props;
  const cooldown = props.cooldown?.phase === "cooldown" ? props.cooldown : null;
  const expired = useDeadlinePassed(cooldown?.resetAtMs ?? null);
  const cooling = cooldown !== null && !expired;
  if (!cooling && (view.phase === "hidden" || view.phase === "cleared")) return null;
  const unavailable = view.phase === "unavailable";
  const pooled = view.phase === "pooled";
  const quota =
    view.phase === "pooled"
      ? formatComposerQuotaLine(view.quota.windows, resolve)
      : view.phase === "ready"
        ? formatComposerQuotaLine(view.snapshot.windows, resolve)
        : "";
  const label = unavailable ? "−" : pooled ? gt`Pool · ${{ quota }}` : quota;
  return (
    <View className="min-w-0 shrink">
      <Pressable
        accessibilityLabel={
          cooling
            ? gt`Quota cooldown`
            : unavailable
              ? gt`Quota unavailable`
              : pooled
                ? gt`Subscription pool remaining quota: ${{ quota }}`
                : gt`Remaining quota ${{ quota: label }}`
        }
        accessibilityRole="button"
        accessibilityHint={gt`Show quota details`}
        hitSlop={8}
        onPress={props.onPress}
        className="max-w-full rounded-lg px-1.5 py-1 active:opacity-60"
      >
        <Text
          className={cn(props.size === "large" ? "text-sm" : "text-2xs", "text-foreground-muted")}
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {cooling ? (
            <>
              {cooldown.reason === "rate_limited" ? gt`Rate limited` : gt`Quota cooldown`}
              {cooldown.resetAtMs !== null ? (
                <>
                  {" · "}
                  <ProviderCooldownTime {...cooldown} compact />
                </>
              ) : null}
            </>
          ) : (
            label
          )}
        </Text>
      </Pressable>
    </View>
  );
}
