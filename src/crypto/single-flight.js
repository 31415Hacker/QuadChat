// Share one in-flight request for the same key; never cache a failure or result.
export function createSingleFlight() {
  const pending = new Map();
  return (key, work) => {
    if (pending.has(key)) return pending.get(key);
    const promise = Promise.resolve().then(work).finally(() => {
      if (pending.get(key) === promise) pending.delete(key);
    });
    pending.set(key, promise);
    return promise;
  };
}
