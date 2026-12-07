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
    // bookings (migrations/…_events_api.sql)
    case 'WSB01':
      return new ApiError(409, 'sold_out', e.message);
    case 'WSB02':
      return new ApiError(409, 'booking_closed', e.message);
    case 'WSB03':
      return new ApiError(403, 'not_eligible', e.message, e.details ? { reason: e.details } : undefined);
    case 'WSB04':
      return new ApiError(409, 'already_booked', e.message);
    case 'WSB05':
      return new ApiError(409, 'conflict', e.message);
    case 'WSB06':
      return new ApiError(403, 'quiz_required', e.message);
    case 'WSB07': // hq paused booking (settings: booking.enabled)
      return new ApiError(503, 'payments_unavailable', e.message);
    case 'WSB08':
      return new ApiError(403, 'account_suspended', e.message);
    // admin (migrations/…_staff_rbac.sql)
    case 'WS403':
      return new ApiError(403, 'forbidden', e.message, e.details ? { permission: e.details } : undefined);
    case 'WSA09':
      return new ApiError(409, 'stale', e.message);
    case 'WSA10':
      return new ApiError(409, 'in_use', e.message, e.details ? { detail: e.details } : undefined);
    case '23505': // unique_violation (e.g. a slug that's taken)
      return new ApiError(409, 'conflict', 'already_exists', constraintOf(e));
    case '23514': // check_violation
    case '23502': // not_null_violation
    case '23503': // foreign_key_violation
    case '22P02': // invalid_text_representation
    case '22001': // string_data_right_truncation
    case '22003': // numeric_value_out_of_range
    case '22007': // invalid_datetime_format
    case '22008': // datetime_field_overflow
      return new ApiError(422, 'validation_failed', 'invalid_value', constraintOf(e));
    default:
      return new ApiError(500, 'internal', 'internal_error');
  }
}

/** The constraint a 23xxx error names ("events_slug_check"), so a form can point at the field. */
function constraintOf(e: DbError): { constraint: string } | undefined {
  const m = /constraint "([a-z0-9_]{1,63})"/.exec(e.message);
  return m ? { constraint: m[1]! } : undefined;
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
