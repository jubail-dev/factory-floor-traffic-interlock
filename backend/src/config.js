import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(overrides = {}) {
  return {
    PORT: parsePositiveInt(process.env.PORT, 4000),
    DB_PATH: process.env.DB_PATH || path.resolve(__dirname, '../data/traffic.db'),
    YELLOW_DURATION_MS: 5000,
    ALL_RED_DURATION_MS: 2000,
    MIN_GREEN_DURATION_MS: parsePositiveInt(process.env.MIN_GREEN_DURATION_MS, 5000),
    ACK_TIMEOUT_MS: parsePositiveInt(process.env.ACK_TIMEOUT_MS, 3000),
    STARVATION_THRESHOLD_MS: parsePositiveInt(process.env.STARVATION_THRESHOLD_MS, 20000),
    MANUAL_DEFAULT_DURATION_SEC: parsePositiveInt(process.env.MANUAL_DEFAULT_DURATION_SEC, 30),
    SCORING: {
      queueWeight: 10,
      waitWeightPerSec: 2,
      starvationBonus: 1000,
    },
    ...overrides,
  };
}

export const DEFAULT_CONFIG = loadConfig();
