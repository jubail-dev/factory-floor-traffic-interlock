import { Router } from 'express';

export function createJunctionRouter({ service }) {
  const router = Router();

  router.get('/', (_req, res) => {
    const junctions = service.listJunctions();
    res.status(200).json({ junctions });
  });

  router.post('/', async (req, res) => {
    const result = await service.createJunction(req.body);
    res.status(201).json(result);
  });

  router.get('/:id', (req, res) => {
    const details = service.getJunctionDetails(req.params.id);
    if (!details) {
      return res.status(404).json({
        error: {
          code: 'JUNCTION_NOT_FOUND',
          message: `Junction "${req.params.id}" not found.`,
        },
      });
    }
    return res.status(200).json(details);
  });

  router.post('/:id/events', async (req, res) => {
    const result = await service.submitTelemetry(req.params.id, req.body);
    res.status(200).json(result);
  });

  router.post('/:id/emergency', async (req, res) => {
    const result = await service.submitEmergency(req.params.id, req.body);
    res.status(200).json(result);
  });

  router.post('/:id/manual', async (req, res) => {
    const result = await service.activateManualOverride(req.params.id, req.body);
    res.status(200).json(result);
  });

  router.post('/:id/auto', async (req, res) => {
    const result = await service.returnToAuto(req.params.id);
    res.status(200).json(result);
  });

  router.post('/:id/controller/config', async (req, res) => {
    const result = await service.updateControllerConfig(req.params.id, req.body);
    res.status(200).json(result);
  });

  router.post('/:id/controller/ack', async (req, res) => {
    const result = await service.submitControllerAck(req.params.id, req.body);
    res.status(200).json(result);
  });

  router.post('/:id/controller/recover', async (req, res) => {
    const result = await service.recoverController(req.params.id);
    res.status(200).json(result);
  });

  router.get('/:id/audit', (req, res) => {
    const { event_type, direction, mode, limit } = req.query;
    const logs = service.queryAuditLogs(req.params.id, {
      event_type: event_type ? String(event_type) : undefined,
      direction: direction ? String(direction) : undefined,
      mode: mode ? String(mode) : undefined,
      limit: limit ? Number(limit) : undefined,
    });

    if (logs === null) {
      return res.status(404).json({
        error: {
          code: 'JUNCTION_NOT_FOUND',
          message: `Junction "${req.params.id}" not found.`,
        },
      });
    }

    return res.status(200).json({
      junction_id: req.params.id,
      count: logs.length,
      logs,
    });
  });

  return router;
}
