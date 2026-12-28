export function createReadPollingPolicy(intervalMs = 60000) {
  let failures = 0;
  let nextAttempt = 0;
  let pending = false;
  return {
    start(visible: boolean) {
      if (!visible || pending || Date.now() < nextAttempt) return false;
      pending = true;
      return true;
    },
    success() {
      failures = 0;
      nextAttempt = Date.now() + intervalMs;
      pending = false;
    },
    failure() {
      failures += 1;
      nextAttempt = Date.now() + Math.min(300000, intervalMs * 2 ** (failures - 1));
      pending = false;
    },
  };
}