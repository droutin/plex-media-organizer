/** Message of an Error, or the stringified thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The message, followed by one message per inner error when the error is an AggregateError. */
export function errorMessages(error: unknown): string[] {
  return error instanceof AggregateError
    ? [error.message, ...error.errors.map(errorMessage)]
    : [errorMessage(error)]
}
