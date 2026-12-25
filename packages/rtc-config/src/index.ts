import { z } from 'zod';

const RESERVED_PRODUCTION_PORTS = new Set([3100, 3101, 3102, 3105]);

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  RTC_API_PORT: z.coerce.number().int().min(1024).max(65535).default(3201),
  RTC_SIGNALING_PORT: z.coerce.number().int().min(1024).max(65535).default(3202),
  RTC_ADMIN_API_PORT: z.coerce.number().int().min(1024).max(65535).default(3203),
  DEVELOPER_PORTAL_PORT: z.coerce.number().int().min(1024).max(65535).default(3204),
  SUPER_ADMIN_PORTAL_PORT: z.coerce.number().int().min(1024).max(65535).default(3205),
  RTC_MEDIA_NODE_PORT: z.coerce.number().int().min(1024).max(65535).default(3211),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/astitva_rtc_dev'),
  MONGODB_DB_NAME: z.string().min(1).default('astitva_rtc_dev'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  REDIS_NAMESPACE_ASTITVA: z.string().min(1).default('astitva:rtc'),
  REDIS_NAMESPACE_YARO: z.string().min(1).default('yaro:rtc'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CREDENTIALS_ENCRYPTION_KEY: z
    .string()
    .min(32, 'CREDENTIALS_ENCRYPTION_KEY must be at least 32 characters'),
  MEDIA_NODE_AUTH_SECRET: z
    .string()
    .min(16)
    .default('dev-only-media-node-secret-key'),
  TURN_SHARED_SECRET: z
    .string()
    .min(16)
    .default('dev-only-change-me-coturn-secret'),
  STUN_URLS: z.string().default('stun:127.0.0.1:3478'),
  TURN_URLS: z
    .string()
    .default('turn:127.0.0.1:3478?transport=udp,turn:127.0.0.1:3478?transport=tcp'),
  MEDIASOUP_LISTEN_IP: z.string().default('127.0.0.1'),
  MEDIASOUP_ANNOUNCED_IP: z.string().default('127.0.0.1'),
  MEDIASOUP_MIN_PORT: z.coerce.number().int().min(1024).max(65535).default(40000),
  MEDIASOUP_MAX_PORT: z.coerce.number().int().min(1024).max(65535).default(40100),
  RTC_TOKEN_TTL_SECONDS: z.coerce.number().int().min(30).max(86400).default(3600),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  JWT_REFRESH_TTL_SECONDS: z.coerce.number().int().min(300).max(2592000).default(604800),
  CORS_ORIGINS: z
    .string()
    .default('http://127.0.0.1:3204,http://127.0.0.1:3205,http://127.0.0.1:3206'),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10000).default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
});

export type AppConfig = z.infer<typeof ConfigSchema> & {
  corsOriginsList: string[];
  stunUrlsList: string[];
  turnUrlsList: string[];
};

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid RTC configuration: ${parsed.error.message}`);
  }

  const data = parsed.data;

  for (const port of [
    data.RTC_API_PORT,
    data.RTC_SIGNALING_PORT,
    data.RTC_ADMIN_API_PORT,
    data.DEVELOPER_PORTAL_PORT,
    data.SUPER_ADMIN_PORTAL_PORT,
    data.RTC_MEDIA_NODE_PORT,
  ]) {
    if (RESERVED_PRODUCTION_PORTS.has(port)) {
      throw new Error(
        `Port ${port} is reserved for existing Yaro production services and cannot be used.`,
      );
    }
  }

  if (
    !data.REDIS_NAMESPACE_ASTITVA.startsWith('astitva:rtc') ||
    !data.REDIS_NAMESPACE_YARO.startsWith('yaro:rtc')
  ) {
    throw new Error(
      'Redis namespaces must remain isolated under astitva:rtc* and yaro:rtc*',
    );
  }

  return {
    ...data,
    corsOriginsList: data.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    stunUrlsList: data.STUN_URLS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    turnUrlsList: data.TURN_URLS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
