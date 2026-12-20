export const DEFAULT_AFK_MINUTES = 5;

export function normalizeAfkMinutes(value) {
  return Number.isInteger(value) && value >= 1 && value <= 60 ? value : DEFAULT_AFK_MINUTES;
}
