const connection = (navigator as Navigator & {
  connection?: { saveData?: boolean; effectiveType?: string };
}).connection;

// Sample once per visit so the layout stays stable when the connection fluctuates.
// Without a network estimate, use time from navigation to app startup as a signal.
const effectiveType = connection?.effectiveType;
export const constrainedStartup =
  connection?.saveData === true ||
  (effectiveType
    ? effectiveType === "slow-2g" || effectiveType === "2g" || effectiveType === "3g"
    : performance.now() >= 2_000);
