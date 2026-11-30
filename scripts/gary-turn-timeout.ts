const schedulerError = "app/scheduler/act/error";

export function retryWindow(events, requestedAt) {
  const failures = events.filter(
    (event) => event.key === schedulerError && event.timestamp >= requestedAt,
  );
  const last = failures.at(-1)?.data;
  return {
    extend: last?.recoverable === true && last.paused === false,
    message: typeof last?.message === "string" ? last.message : "",
  };
}
