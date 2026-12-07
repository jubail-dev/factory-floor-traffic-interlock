import { Router } from 'express';

export function createHealthRouter({ db, config, startedAt }) {
  const router = Router();

  router.get('/', (_req, res) => {
    db.prepare('SELECT 1 AS ok').get();
    res.status(200).json({
      status: 'ok',
      database: 'connected',
      timestamp: Date.now(),
      uptime_ms: Date.now() - startedAt,
      config: {
        yellow_duration_ms: config.YELLOW_DURATION_MS,
        all_red_duration_ms: config.ALL_RED_DURATION_MS,
        min_green_duration_ms: config.MIN_GREEN_DURATION_MS,
        ack_timeout_ms: config.ACK_TIMEOUT_MS,
        starvation_threshold_ms: config.STARVATION_THRESHOLD_MS,
      },
    });
  });

  return router;
}
