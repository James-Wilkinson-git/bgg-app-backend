const log = (message) => console.log(`[bgg-app-backend] ${message}`);

export const loggedAsync =
  (name, fn, getContext) =>
  async (...args) => {
    const context = getContext?.(...args);
    const suffix = context ? ` (${context})` : "";
    log(`${name} start${suffix}`);
    try {
      return await fn(...args);
    } finally {
      log(`${name} stop${suffix}`);
    }
  };

export { log };
