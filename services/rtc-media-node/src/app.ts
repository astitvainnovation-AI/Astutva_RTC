import crypto from 'node:crypto';
import os from 'node:os';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { RTCAppError, RTCErrorCode, type NodeStatus } from '@yarortc/shared-types';
import type { AppConfig } from '@yarortc/rtc-config';
import type { DataStore } from '@yarortc/db-models';
import type { RedisStateStore } from '@yarortc/redis-state';
import type { SfuEngine } from '@yarortc/sfu-core';

export interface MediaNodeAppOptions {
  nodeId: string;
  region?: string;
  maxRooms?: number;
  config: AppConfig;
  dataStore: DataStore;
  redis: RedisStateStore;
  sfu: SfuEngine;
  logger?: boolean;
}

function timingSafeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sampleHostResources() {
  const totalMb = Math.round(os.totalmem() / 1024 / 1024);
  const freeMb = Math.round(os.freemem() / 1024 / 1024);
  const usedMb = Math.max(0, totalMb - freeMb);
  const loadAvg1m = os.loadavg()[0] ?? 0;
  const cpuCount = Math.max(1, os.cpus().length);
  const cpuPercent = Number(Math.min(100, (loadAvg1m / cpuCount) * 100).toFixed(2));
  return { totalMb, usedMb, cpuPercent };
}

export async function buildMediaNodeApp(opts: MediaNodeAppOptions): Promise<{
  app: FastifyInstance;
  publishHeartbeat: () => Promise<void>;
  setNodeStatus: (status: NodeStatus) => Promise<void>;
}> {
  const { nodeId, config, dataStore, redis, sfu } = opts;
  const region = opts.region ?? 'local-dev';
  const maxRooms = opts.maxRooms ?? 200;
  let currentStatus: NodeStatus = 'active';

  const app = Fastify({ logger: opts.logger ?? false });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof RTCAppError) {
      return reply.status(err.statusCode).send({
        error: { code: err.code, message: err.message },
      });
    }
    return reply.status(500).send({
      error: { code: RTCErrorCode.INTERNAL_ERROR, message: 'Internal media node error' },
    });
  });

  function verifyNodeAuth(req: FastifyRequest): void {
    const header = req.headers['x-node-secret'];
    if (
      typeof header !== 'string' ||
      !timingSafeSecretMatch(header, config.MEDIA_NODE_AUTH_SECRET)
    ) {
      throw new RTCAppError(
        RTCErrorCode.UNAUTHORIZED,
        'Invalid or missing media node authentication secret',
        401,
      );
    }
  }

  async function publishHeartbeat(): Promise<void> {
    const now = new Date();
    const host = sampleHostResources();
    const metrics = await sfu.getMetrics();
    const status: NodeStatus = metrics.draining ? 'draining' : currentStatus;

    await dataStore.upsertRtcNode({
      _id: nodeId,
      nodeId,
      region,
      hostname: os.hostname(),
      publicIp: config.MEDIASOUP_ANNOUNCED_IP,
      controlPort: config.RTC_MEDIA_NODE_PORT,
      status,
      cpuPercent: host.cpuPercent,
      memoryUsedMb: host.usedMb,
      memoryTotalMb: host.totalMb,
      networkRxKbps: 0,
      networkTxKbps: 0,
      activeWorkers: metrics.workers.filter((w) => w.status !== 'dead').length,
      activeRooms: metrics.activeRouters,
      maxRooms,
      lastHeartbeatAt: now,
      createdAt: now,
      updatedAt: now,
    });

    for (const w of metrics.workers) {
      await dataStore.upsertRtcWorker({
        _id: w.workerId,
        workerId: w.workerId,
        nodeId,
        pid: w.pid,
        status: w.status,
        routerCount: w.routerCount,
        cpuPercent: w.cpuPercent,
        memoryRssMb: w.memoryRssMb,
        updatedAt: now,
      });
    }

    await redis.saveNodeHeartbeat(
      nodeId,
      {
        nodeId,
        status,
        cpuPercent: host.cpuPercent,
        memoryUsedMb: host.usedMb,
        activeRooms: metrics.activeRouters,
        updatedAtMs: now.getTime(),
      },
      15,
    );
  }

  async function setNodeStatus(status: NodeStatus): Promise<void> {
    currentStatus = status;
    if (status === 'draining') {
      await sfu.drain();
    }
    await dataStore.updateRtcNodeStatus(nodeId, status);
    await publishHeartbeat();
  }

  app.get('/health', async (_req, reply) => {
    const metrics = await sfu.getMetrics();
    return reply.send({
      service: 'rtc-media-node',
      nodeId,
      status: currentStatus,
      activeWorkers: metrics.workers.filter((w) => w.status !== 'dead').length,
      activeRooms: metrics.activeRouters,
    });
  });

  app.get('/internal/status', async (req, reply) => {
    verifyNodeAuth(req);
    const metrics = await sfu.getMetrics();
    const host = sampleHostResources();
    return reply.send({
      nodeId,
      region,
      status: metrics.draining ? 'draining' : currentStatus,
      host,
      sfu: metrics,
    });
  });

  app.post('/internal/drain', async (req, reply) => {
    verifyNodeAuth(req);
    await setNodeStatus('draining');
    return reply.send({ nodeId, status: 'draining' });
  });

  app.post('/internal/disable', async (req, reply) => {
    verifyNodeAuth(req);
    await setNodeStatus('disabled');
    return reply.send({ nodeId, status: 'disabled' });
  });

  app.post('/internal/enable', async (req, reply) => {
    verifyNodeAuth(req);
    await setNodeStatus('active');
    return reply.send({ nodeId, status: 'active' });
  });

  await publishHeartbeat();

  return { app, publishHeartbeat, setNodeStatus };
}
