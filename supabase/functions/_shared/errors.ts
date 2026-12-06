import type { ErrorCode, ErrorEnvelope } from './contract.ts';

/** An error the API turns into a JSON error envelope with a matching HTTP status. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Error raised by the database (PostgREST relays Postgres' SQLSTATE in `code`). */
export class DbError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: string | null,
  ) {
    super(message);
    this.name = 'DbError';
  }
}

/** Maps our custom SQLSTATEs (see migrations/…_api_functions.sql) and common Postgres errors. */
export function fromDbError(e: DbError): ApiError {
  switch (e.code) {
    case 'WS404':
      return new ApiError(404, 'not_found', e.message);
    case 'WS422':
      return new ApiError(422, 'validation_failed', e.message, e.details ?? undefined);
    case 'WS409':
      return new ApiError(409, 'locked', e.message);
    case 'WS412':
      return new ApiError(412, 'incomplete', e.message, { missing: (e.details ?? '').split(',').filter(Boolean) });
    case 'WS429':
      return new ApiError(429, 'rate_limited', e.message);
    case '23514': // check_violation
    case '23502': // not_null_violation
    case '23503': // foreign_key_violation
    case '22P02': // invalid_text_representation
    case '22001': // string_data_right_truncation
    case '22003': // numeric_value_out_of_range
      return new ApiError(422, 'validation_failed', 'invalid_value');
    default:
      return new ApiError(500, 'internal', 'internal_error');
  }
}

export function envelope(err: ApiError, requestId: string): ErrorEnvelope {
  return {
    error: {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
      requestId,
    },
  };
}
