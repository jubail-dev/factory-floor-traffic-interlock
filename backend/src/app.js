import cors from 'cors';
import express from 'express';

import { loadConfig } from './config.js';
import { SimulatedControllerAdapter } from './controller/controllerAdapter.js';
import { openDatabase } from './db/connection.js';
import { TrafficRepository } from './db/repository.js';
import { initializeSchema } from './db/schema.js';
import { DomainValidationError } from './domain/validator.js';
import { createHealthRouter } from './routes/healthRoutes.js';
import { createJunctionRouter } from './routes/junctionRoutes.js';
import { JunctionQueue } from './runtime/junctionQueue.js';
import { JunctionService } from './runtime/junctionService.js';

export function createTrafficRuntime({
  configOverrides = {},
  autoAckDelayMs = 10,
  runStartupRecovery = true,
} = {}) {
  const config = loadConfig(configOverrides);
  const startedAt = Date.now();

  const db = openDatabase(config.DB_PATH);
  initializeSchema(db);

  const repository = new TrafficRepository(db);
  const queue = new JunctionQueue();
  const controllerAdapter = new SimulatedControllerAdapter({ autoAckDelayMs });
  const service = new JunctionService({
    repository,
    queue,
    controllerAdapter,
    config,
  });

  const recoveryResults = runStartupRecovery ? service.recoverOnStartup() : [];

  const app = express();
  app.use(cors());
  app.use(express.json());

  app.use('/api/health', createHealthRouter({ db, config, startedAt }));
  app.use('/api/junctions', createJunctionRouter({ service }));

  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: `Cannot ${req.method} ${req.originalUrl}`,
      },
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Invalid JSON request body.',
        },
      });
    }

    if (err instanceof DomainValidationError) {
      return res.status(err.statusCode || 400).json({
        error: {
          code: err.code,
          message: err.message,
        },
      });
    }

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unexpected internal server error.',
      },
    });
  });

  const close = () => {
    service.shutdown();
    db.close();
  };

  return {
    app,
    config,
    db,
    repository,
    queue,
    controllerAdapter,
    service,
    recoveryResults,
    close,
  };
}
