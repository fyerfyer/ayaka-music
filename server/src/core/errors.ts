export function statusError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
