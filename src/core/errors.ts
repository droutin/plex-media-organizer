/** Message of an Error, or the stringified thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One message per inner error of an AggregateError, otherwise the single message. */
export function errorMessages(error: unknown): string[] {
  return error instanceof AggregateError ? error.errors.map(errorMessage) : [errorMessage(error)]
}
