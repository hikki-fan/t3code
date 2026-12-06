import { after, type LiveActivity } from "expo-widgets";
import AgentActivity, { type AgentActivityProps } from "../../widgets/AgentActivity";

export function dismissEndedAgentLiveActivities() {
  AgentActivity.dismissEnded();
}

export function getAgentLiveActivities() {
  return AgentActivity.getInstances();
}

export function startAgentLiveActivity(props: AgentActivityProps, staleDate?: Date) {
  return AgentActivity.start(props, undefined, staleDate);
}

export function endAgentLiveActivity(
  activity: LiveActivity<AgentActivityProps>,
  options?: {
    readonly dismissAfterDate?: Date;
    readonly props?: AgentActivityProps;
    readonly contentDate?: Date;
  },
) {
  const policy = options?.dismissAfterDate ? after(options.dismissAfterDate) : "immediate";
  return activity.end(policy, options?.props, options?.contentDate);
}
