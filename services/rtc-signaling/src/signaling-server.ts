import crypto from 'node:crypto';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  RTCAppError,
  RTCErrorCode,
  RtcConsumerCreatePayloadSchema,
  RtcJoinPayloadSchema,
  RtcProducerClosePayloadSchema,
  RtcProducerCreatePayloadSchema,
  RtcQualityReportPayloadSchema,
  RtcTransportConnectPayloadSchema,
  RtcTransportCreatePayloadSchema,
  SIGNALING_PROTOCOL_VERSION,
  SignalingEnvelopeSchema,
  type RtcParticipantRole,
  type SignalingEnvelope,
  type SignalingEventType,
  type TenantNamespace,
} from '@yarortc/shared-types';
import type { AppConfig } from '@yarortc/rtc-config';
import {
  decryptSecret,
  generateTurnCredentials,
  verifyRtcToken,
} from '@yarortc/shared-crypto';
import type { DataStore } from '@yarortc/db-models';
import type { RedisStateStore } from '@yarortc/redis-state';
import type { SfuEngine } from '@yarortc/sfu-core';

const PUBLISH_ALLOWED_ROLES = new Set<RtcParticipantRole>([
  'publisher',
  'host',
  'co_host',
]);

interface ConnectedClient {
  ws: WebSocket;
  sessionId?: string;
  participantId?: string;
  roomId?: string;
  orgId?: string;
  projectId?: string;
  namespace?: TenantNamespace;
  uid?: string;
  role?: RtcParticipantRole;
  processedRequests: Map<string, SignalingEnvelope>;
}

export interface SignalingServerDeps {
  nodeId: string;
  config: AppConfig;
  dataStore: DataStore;
  redis: RedisStateStore;
  sfu: SfuEngine;
}

export interface SignalingServerHandle {
  httpServer: http.Server;
  wss: WebSocketServer;
  port: number;
  close(): Promise<void>;
}

function sendEnvelope(
  ws: WebSocket,
  type: SignalingEventType,
  requestId: string,
  sessionId: string,
  payload: unknown,
): SignalingEnvelope {
  const envelope: SignalingEnvelope = {
    protocolVersion: SIGNALING_PROTOCOL_VERSION,
    type,
    requestId,
    sessionId,
    timestamp: Date.now(),
    payload,
  };
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(envelope));
  }
  return envelope;
}

function sendError(
  ws: WebSocket,
  requestId: string,
  sessionId: string,
  err: unknown,
): void {
  const code =
    err instanceof RTCAppError ? err.code : RTCErrorCode.INTERNAL_ERROR;
  const message =
    err instanceof Error ? err.message : 'Unexpected signaling error';
  sendEnvelope(ws, 'rtc:error', requestId, sessionId, { code, message });
}

export async function startSignalingServer(
  deps: SignalingServerDeps,
  listenPort = deps.config.RTC_SIGNALING_PORT,
): Promise<SignalingServerHandle> {
  const { config, dataStore, redis, sfu, nodeId } = deps;
  const clientsBySession = new Map<string, ConnectedClient>();
  const sessionsByRoom = new Map<string, Set<string>>();

  const httpServer = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/health') {
      const sfuMetrics = await sfu.getMetrics();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'rtc-signaling',
          protocolVersion: SIGNALING_PROTOCOL_VERSION,
          status: 'ok',
          activeSessions: clientsBySession.size,
          activeRooms: sessionsByRoom.size,
          sfu: sfuMetrics,
        }),
      );
      return;
    }
    if (req.url === '/metrics') {
      const sfuMetrics = await sfu.getMetrics();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          activeRooms: sessionsByRoom.size,
          activeParticipants: clientsBySession.size,
          activeTransports: sfuMetrics.activeTransports,
          activeProducers: sfuMetrics.activeProducers,
          activeConsumers: sfuMetrics.activeConsumers,
          workers: sfuMetrics.workers,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ server: httpServer });

  function broadcastToRoom(
    roomId: string,
    excludeSessionId: string,
    type: SignalingEventType,
    payload: unknown,
  ): void {
    const members = sessionsByRoom.get(roomId);
    if (!members) return;
    for (const sid of members) {
      if (sid === excludeSessionId) continue;
      const peer = clientsBySession.get(sid);
      if (peer) {
        sendEnvelope(peer.ws, type, crypto.randomUUID(), sid, payload);
      }
    }
  }

  async function cleanupClient(client: ConnectedClient): Promise<void> {
    const { sessionId, roomId, participantId, namespace, uid, projectId } = client;
    if (!sessionId || !roomId) return;

    clientsBySession.delete(sessionId);
    const roomSet = sessionsByRoom.get(roomId);
    roomSet?.delete(sessionId);

    const closedProducerIds = await sfu.closeSessionResources(sessionId);
    const now = new Date();
    for (const pid of closedProducerIds) {
      await dataStore.closeRtcProducer(pid, now);
    }

    if (participantId) {
      await dataStore.markParticipantDisconnected(participantId, now);
    }
    await dataStore.closeRtcSession(sessionId, now);
    if (namespace) {
      await redis.removeParticipantState(namespace, roomId, sessionId);
    }

    broadcastToRoom(roomId, sessionId, 'rtc:participant:left', {
      sessionId,
      uid,
      closedProducerIds,
    });

    if (roomSet && roomSet.size === 0) {
      sessionsByRoom.delete(roomId);
      await sfu.closeRouter(roomId);
      await dataStore.closeRtcRoom(roomId, now);
      if (namespace && projectId) {
        const room = await dataStore.findRoomById(roomId);
        if (room) {
          await redis.deleteRoomState(namespace, projectId, room.channelName);
        }
      }
    }

    client.sessionId = undefined;
    client.roomId = undefined;
  }

  async function handleMessage(client: ConnectedClient, raw: string): Promise<void> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      sendError(client.ws, 'unknown', client.sessionId ?? '', new RTCAppError(
        RTCErrorCode.VALIDATION_ERROR,
        'Invalid JSON payload',
        400,
      ));
      return;
    }

    const envRes = SignalingEnvelopeSchema.safeParse(parsedJson);
    if (!envRes.success) {
      sendError(
        client.ws,
        'unknown',
        client.sessionId ?? '',
        new RTCAppError(RTCErrorCode.VALIDATION_ERROR, 'Invalid signaling envelope', 400),
      );
      return;
    }

    const env = envRes.data;

    // Idempotency cache per connection
    const cached = client.processedRequests.get(env.requestId);
    if (cached) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(JSON.stringify(cached));
      }
      return;
    }

    try {
      if (env.type === 'rtc:join') {
        const payload = RtcJoinPayloadSchema.parse(env.payload);

        const project = await dataStore.findProjectByAppId(payload.appId);
        if (!project) {
          throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project App ID not found', 404);
        }
        if (project.status !== 'active') {
          throw new RTCAppError(RTCErrorCode.PROJECT_DISABLED, 'Project is disabled', 403);
        }
        const org = await dataStore.findOrganizationById(project.orgId);
        if (!org || org.status === 'suspended') {
          throw new RTCAppError(RTCErrorCode.ORG_SUSPENDED, 'Organization is suspended', 403);
        }
        const cred = await dataStore.getActiveCredential(org._id, project._id);
        if (!cred) {
          throw new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'No active App Certificate', 401);
        }
        const cert = decryptSecret(cred.certificateEncrypted, config.CREDENTIALS_ENCRYPTION_KEY);
        const claims = verifyRtcToken(payload.token, cert, project.appId);

        if (claims.channelName !== payload.channelName || claims.uid !== payload.uid) {
          throw new RTCAppError(
            RTCErrorCode.FORBIDDEN,
            'Token channelName or uid mismatch',
            403,
          );
        }
        if (await redis.isRtcTokenRevoked(org.namespace, claims.jti)) {
          throw new RTCAppError(RTCErrorCode.TOKEN_REVOKED, 'RTC token has been revoked', 401);
        }

        // Find or create room & SFU router
        let room = await dataStore.findActiveRoom(project._id, payload.channelName);
        if (!room) {
          const roomId = `room-${crypto.randomUUID()}`;
          const routerInfo = await sfu.createRouter(roomId);
          room = await dataStore.createRtcRoom({
            _id: roomId,
            roomId,
            orgId: org._id,
            projectId: project._id,
            appId: project.appId,
            namespace: org.namespace,
            channelName: payload.channelName,
            nodeId,
            routerId: routerInfo.routerId,
            status: 'active',
            maxParticipants: project.limits.maxConcurrentUsers,
            createdAt: new Date(),
          });
          await redis.saveRoomState(org.namespace, project._id, payload.channelName, {
            roomId: room.roomId,
            projectId: project._id,
            channelName: payload.channelName,
            nodeId,
            routerId: routerInfo.routerId,
            createdAtMs: Date.now(),
          });
        }

        const routerInfo = await sfu.createRouter(room.roomId);
        const activePeers = await dataStore.listActiveParticipants(room.roomId);
        if (activePeers.length >= room.maxParticipants) {
          throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Room capacity reached', 403);
        }

        // Handle duplicate UID or reconnectSessionId: clean up stale session resources first
        if (payload.reconnectSessionId) {
          const oldPeer = clientsBySession.get(payload.reconnectSessionId);
          if (oldPeer && oldPeer !== client) {
            await cleanupClient(oldPeer);
            oldPeer.ws.close(4001, 'Replaced by reconnected session');
          } else {
            await sfu.closeSessionResources(payload.reconnectSessionId);
          }
        }
        for (const [oldSid, peer] of clientsBySession.entries()) {
          if (peer.roomId === room.roomId && peer.uid === payload.uid && peer !== client) {
            await cleanupClient(peer);
            peer.ws.close(4001, 'Replaced by new connection');
            clientsBySession.delete(oldSid);
          }
        }

        const sessionId = payload.reconnectSessionId ?? `sess-${crypto.randomUUID()}`;
        const participantId = `part-${crypto.randomUUID()}`;
        const now = new Date();

        await dataStore.createRtcSession({
          _id: sessionId,
          sessionId,
          roomId: room.roomId,
          orgId: org._id,
          projectId: project._id,
          uid: payload.uid,
          role: claims.role,
          tokenJti: claims.jti,
          connectedAt: now,
          expiresAt: new Date(claims.expiresAt * 1000),
        });

        await dataStore.upsertRtcParticipant({
          _id: participantId,
          participantId,
          sessionId,
          roomId: room.roomId,
          orgId: org._id,
          projectId: project._id,
          uid: payload.uid,
          role: claims.role,
          status: 'connected',
          joinedAt: now,
        });

        await redis.upsertParticipantState(org.namespace, room.roomId, {
          sessionId,
          uid: payload.uid,
          role: claims.role,
          joinedAtMs: now.getTime(),
        });

        client.sessionId = sessionId;
        client.participantId = participantId;
        client.roomId = room.roomId;
        client.orgId = org._id;
        client.projectId = project._id;
        client.namespace = org.namespace;
        client.uid = payload.uid;
        client.role = claims.role;

        clientsBySession.set(sessionId, client);
        if (!sessionsByRoom.has(room.roomId)) {
          sessionsByRoom.set(room.roomId, new Set());
        }
        sessionsByRoom.get(room.roomId)!.add(sessionId);

        const existingProducers = await dataStore.listActiveProducers(room.roomId);
        const turnCreds = generateTurnCredentials(
          payload.uid,
          config.TURN_SHARED_SECRET,
          3600,
          [...config.stunUrlsList, ...config.turnUrlsList],
        );

        const joinedEnv = sendEnvelope(client.ws, 'rtc:joined', env.requestId, sessionId, {
          roomId: room.roomId,
          sessionId,
          uid: payload.uid,
          role: claims.role,
          rtpCapabilities: routerInfo.rtpCapabilities,
          iceServers: [
            { urls: config.stunUrlsList },
            {
              urls: config.turnUrlsList,
              username: turnCreds.username,
              credential: turnCreds.credential,
            },
          ],
          participants: activePeers.map((p) => ({
            sessionId: p.sessionId,
            uid: p.uid,
            role: p.role,
          })),
          producers: existingProducers.map((p) => ({
            producerId: p.producerId,
            sessionId: p.sessionId,
            uid: p.uid,
            kind: p.kind,
          })),
        });
        client.processedRequests.set(env.requestId, joinedEnv);

        broadcastToRoom(room.roomId, sessionId, 'rtc:participant:joined', {
          sessionId,
          uid: payload.uid,
          role: claims.role,
        });
        return;
      }

      // All subsequent events require an active joined session
      if (!client.sessionId || !client.roomId || !client.role || !client.uid) {
        throw new RTCAppError(
          RTCErrorCode.UNAUTHORIZED,
          'Must join a room before sending signaling events',
          401,
        );
      }

      switch (env.type) {
        case 'rtc:leave': {
          const sid = client.sessionId;
          await cleanupClient(client);
          const leftEnv = sendEnvelope(client.ws, 'rtc:left', env.requestId, sid, {
            sessionId: sid,
          });
          client.processedRequests.set(env.requestId, leftEnv);
          break;
        }
        case 'rtc:transport:create': {
          const payload = RtcTransportCreatePayloadSchema.parse(env.payload);
          const transport = await sfu.createWebRtcTransport(
            client.roomId,
            client.sessionId,
            payload.direction,
          );
          const out = sendEnvelope(
            client.ws,
            'rtc:transport:created',
            env.requestId,
            client.sessionId,
            transport,
          );
          client.processedRequests.set(env.requestId, out);
          break;
        }
        case 'rtc:transport:connect': {
          const payload = RtcTransportConnectPayloadSchema.parse(env.payload);
          await sfu.connectWebRtcTransport(payload.transportId, payload.dtlsParameters);
          const out = sendEnvelope(
            client.ws,
            'rtc:transport:connected',
            env.requestId,
            client.sessionId,
            { transportId: payload.transportId },
          );
          client.processedRequests.set(env.requestId, out);
          break;
        }
        case 'rtc:producer:create': {
          if (!PUBLISH_ALLOWED_ROLES.has(client.role)) {
            throw new RTCAppError(
              RTCErrorCode.FORBIDDEN,
              `Role "${client.role}" is not authorized to publish media`,
              403,
            );
          }
          const payload = RtcProducerCreatePayloadSchema.parse(env.payload);
          const prod = await sfu.createProducer(
            payload.transportId,
            payload.kind,
            payload.rtpParameters,
          );
          await dataStore.createRtcProducer({
            _id: prod.producerId,
            producerId: prod.producerId,
            roomId: client.roomId,
            sessionId: client.sessionId,
            uid: client.uid,
            kind: prod.kind,
            transportId: payload.transportId,
            paused: false,
            createdAt: new Date(),
          });
          const out = sendEnvelope(
            client.ws,
            'rtc:producer:created',
            env.requestId,
            client.sessionId,
            prod,
          );
          client.processedRequests.set(env.requestId, out);

          broadcastToRoom(client.roomId, client.sessionId, 'rtc:producer:created', {
            producerId: prod.producerId,
            kind: prod.kind,
            sessionId: client.sessionId,
            uid: client.uid,
          });
          break;
        }
        case 'rtc:consumer:create': {
          const payload = RtcConsumerCreatePayloadSchema.parse(env.payload);
          const cons = await sfu.createConsumer(
            client.roomId,
            payload.transportId,
            payload.producerId,
            payload.rtpCapabilities,
          );
          await dataStore.createRtcConsumer({
            _id: cons.consumerId,
            consumerId: cons.consumerId,
            roomId: client.roomId,
            sessionId: client.sessionId,
            producerId: payload.producerId,
            uid: client.uid,
            kind: cons.kind,
            transportId: payload.transportId,
            paused: cons.paused,
            createdAt: new Date(),
          });
          const out = sendEnvelope(
            client.ws,
            'rtc:consumer:created',
            env.requestId,
            client.sessionId,
            cons,
          );
          client.processedRequests.set(env.requestId, out);
          break;
        }
        case 'rtc:producer:close': {
          const payload = RtcProducerClosePayloadSchema.parse(env.payload);
          await sfu.closeProducer(payload.producerId);
          await dataStore.closeRtcProducer(payload.producerId, new Date());
          broadcastToRoom(client.roomId, client.sessionId, 'rtc:producer:close', {
            producerId: payload.producerId,
            sessionId: client.sessionId,
          });
          break;
        }
        case 'rtc:producer:pause':
        case 'rtc:producer:resume': {
          const payload = RtcProducerClosePayloadSchema.parse(env.payload);
          const paused = env.type === 'rtc:producer:pause';
          if (paused) {
            await sfu.pauseProducer(payload.producerId);
          } else {
            await sfu.resumeProducer(payload.producerId);
          }
          const out = sendEnvelope(
            client.ws,
            'rtc:producer:state',
            env.requestId,
            client.sessionId,
            { producerId: payload.producerId, uid: client.uid, paused },
          );
          client.processedRequests.set(env.requestId, out);
          broadcastToRoom(client.roomId, client.sessionId, 'rtc:producer:state', {
            producerId: payload.producerId,
            uid: client.uid,
            paused,
          });
          break;
        }
        case 'rtc:quality:report': {
          const payload = RtcQualityReportPayloadSchema.parse(env.payload);
          await dataStore.appendQualityStat({
            _id: crypto.randomUUID(),
            roomId: client.roomId,
            sessionId: client.sessionId,
            uid: client.uid,
            ...payload,
            recordedAt: new Date(),
          });
          break;
        }
        default:
          throw new RTCAppError(
            RTCErrorCode.VALIDATION_ERROR,
            `Unsupported signaling event "${env.type}"`,
            400,
          );
      }
    } catch (err) {
      sendError(client.ws, env.requestId, client.sessionId ?? env.sessionId, err);
    }
  }

  wss.on('connection', (ws) => {
    const client: ConnectedClient = {
      ws,
      processedRequests: new Map(),
    };

    ws.on('message', (data) => {
      void handleMessage(client, data.toString('utf8'));
    });

    ws.on('close', () => {
      void cleanupClient(client);
    });
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(listenPort, '127.0.0.1', () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;

  return {
    httpServer,
    wss,
    port: actualPort,
    async close() {
      for (const client of [...clientsBySession.values()]) {
        await cleanupClient(client);
        client.ws.close();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
