import { z } from 'zod';

const RESERVED_PRODUCTION_PORTS = new Set([3100, 3101, 3102, 3105]);

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  RTC_API_PORT: z.coerce.number().int().min(1024).max(65535).default(3201),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/astitva_rtc_dev'),
  MONGODB_DB_NAME: z.string().min(1).default('astitva_rtc_dev'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  REDIS_NAMESPACE_ASTITVA: z.string().min(1).default('astitva:rtc'),
  REDIS_NAMESPACE_YARO: z.string().min(1).default('yaro:rtc'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CREDENTIALS_ENCRYPTION_KEY: z
    .string()
    .min(32, 'CREDENTIALS_ENCRYPTION_KEY must be at least 32 characters'),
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
};

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid RTC configuration: ${parsed.error.message}`);
  }

  const data = parsed.data;

  if (RESERVED_PRODUCTION_PORTS.has(data.RTC_API_PORT)) {
    throw new Error(
      `Port ${data.RTC_API_PORT} is reserved for existing Yaro production services and cannot be used.`,
    );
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
  };
}
