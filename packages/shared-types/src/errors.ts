export enum RTCErrorCode {
  UNAUTHORIZED = 'RTC_UNAUTHORIZED',
  FORBIDDEN = 'RTC_FORBIDDEN',
  INVALID_CREDENTIALS = 'RTC_INVALID_CREDENTIALS',
  TOKEN_EXPIRED = 'RTC_TOKEN_EXPIRED',
  TOKEN_REVOKED = 'RTC_TOKEN_REVOKED',
  TOKEN_REUSE_DETECTED = 'RTC_TOKEN_REUSE_DETECTED',
  INVALID_TOKEN = 'RTC_INVALID_TOKEN',
  VALIDATION_ERROR = 'RTC_VALIDATION_ERROR',
  NOT_FOUND = 'RTC_NOT_FOUND',
  CONFLICT = 'RTC_CONFLICT',
  ORG_SUSPENDED = 'RTC_ORG_SUSPENDED',
  PROJECT_DISABLED = 'RTC_PROJECT_DISABLED',
  IP_NOT_ALLOWED = 'RTC_IP_NOT_ALLOWED',
  RATE_LIMITED = 'RTC_RATE_LIMITED',
  INTERNAL_ERROR = 'RTC_INTERNAL_ERROR',
}

export class RTCAppError extends Error {
  public readonly code: RTCErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(
    code: RTCErrorCode,
    message: string,
    statusCode = 400,
    details?: unknown,
  ) {
    super(message);
    this.name = 'RTCAppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
