export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;
export const EXIT_AUTH = 3;
export const EXIT_QUOTA = 4;

export class CliError extends Error {
  readonly exitCode: number;
  readonly errorCode: string;
  readonly status?: number;

  constructor(
    message: string,
    opts: {
      exitCode?: number;
      errorCode?: string;
      status?: number;
    } = {}
  ) {
    super(message);
    this.name = 'CliError';
    this.exitCode = opts.exitCode ?? EXIT_ERROR;
    this.errorCode = opts.errorCode ?? 'CLI_ERROR';
    this.status = opts.status;
  }
}

export function mapHttpStatusToExitCode(status: number): number {
  if (status === 401) return EXIT_AUTH;
  if (status === 403 || status === 429) return EXIT_QUOTA;
  if (status === 400) return EXIT_USAGE;
  return EXIT_ERROR;
}

export function emitCliError(err: unknown, jsonMode: boolean): number {
  const cliErr =
    err instanceof CliError
      ? err
      : new CliError(
          err instanceof Error && err.message ? err.message : 'Unexpected error',
          { exitCode: EXIT_ERROR, errorCode: 'INTERNAL_ERROR' }
        );

  if (jsonMode) {
    const payload: Record<string, unknown> = {
      ok: false,
      error_code: cliErr.errorCode,
      ...(typeof cliErr.status === 'number' ? { status: cliErr.status } : {}),
      message: cliErr.message,
    };
    process.stderr.write(`${JSON.stringify(payload)}\n`);
  } else {
    const codeTag = cliErr.errorCode ? ` [${cliErr.errorCode}]` : '';
    const statusTag = typeof cliErr.status === 'number' ? ` (HTTP ${cliErr.status})` : '';
    process.stderr.write(`Error${codeTag}${statusTag}: ${cliErr.message}\n`);
  }

  return cliErr.exitCode;
}
