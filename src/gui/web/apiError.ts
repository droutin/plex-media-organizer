import type { ErrorCode, ErrorMessage } from '../protocol.ts'

/** A failed API call; `forbidden` and `network` never come from the server's error body. */
export class ApiError extends Error {
  readonly code: ErrorCode | 'forbidden' | 'network'
  readonly status: number

  constructor(code: ApiError['code'], status: number, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** Turns the error member of a stream into the exception the caller handles. */
export function streamError(event: ErrorMessage): ApiError {
  return new ApiError(event.code, 200, event.message)
}

export function hasApiCode(error: unknown, code: ApiError['code']): boolean {
  return error instanceof ApiError && error.code === code
}
