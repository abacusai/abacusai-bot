import { hasLargeContext } from "@abacus-ai/agent/spend-policy";
import { creditMilestonePlan } from "@abacus-ai/contract/credit-thresholds";
import { useQuery } from "@tanstack/react-query";

import {
  FREE_CREDITS_POLL_MS,
  freeCreditsPolling,
  useVerifyClickedAt,
  verifyRecent,
} from "#renderer/lib/free-credits-watch";
import { useAppContext } from "#renderer/lib/use-app-context";

/** Name, photo, plan and credits use the same account RPC on both platforms. */
export const useAccount = () => {
  const { transport } = useAppContext();
  // Re-render on Verify, so the interval below is read again.
  const verifiedAt = useVerifyClickedAt();
  return useQuery({
    ...transport.orpc.account.abacus.queryOptions({ input: { refresh: true } }),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    // Held free credits after Verify: every few seconds, so the unlock shows
    // at once; the ten minutes are counted again after each read.
    refetchInterval: (query) =>
      freeCreditsPolling(query.state.data) ? FREE_CREDITS_POLL_MS : 300_000,
    // The person is in their browser, verifying: this window is behind it.
    refetchIntervalInBackground: verifyRecent(verifiedAt),
  });
};

/**
 * A chat that runs long (a paid plan on Opus or GPT, outside the Basic turn
 * guard's treatment arm), the rule the agent's 400k ceiling uses: where the
 * app shows how full the chat is. Nothing while the plan or the model is not
 * known yet.
 */
export const useLargeContext = (model: string | null | undefined): boolean => {
  const account = useAccount().data;
  return hasLargeContext(
    model ?? "",
    creditMilestonePlan(account) === "paid",
    account?.experiments
  );
};
