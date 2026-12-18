import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { STATUS_CODES } from 'http';
import { Request, Response } from 'express';

/**
 * Global error envelope: RFC 7807 problem+json, per the Indus PM REST
 * specification (the API conventions section of the leadership-issued
 * detailed plan states the spec uses problem+json; this codebase used a
 * bespoke envelope instead until now). `type` is "about:blank" since
 * there is no per-error-code documentation page to point to — per RFC
 * 7807 §4.2, `title` then carries the generic HTTP status phrase.
 * `error` and `message` are kept as extension members (RFC 7807 §3.2
 * explicitly allows them): `error` is the machine-readable business
 * code existing call sites already throw (e.g. `conflict('task_closed',
 * ...)`), `message` mirrors `detail` for callers written against the
 * previous envelope.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    let detail: string | string[] = 'Internal server error';
    let errorCode: string | undefined;

    if (exception instanceof HttpException) {
      const res = exception.getResponse();
      if (typeof res === 'string') {
        detail = res;
      } else if (typeof res === 'object' && res !== null) {
        const body = res as Record<string, unknown>;
        detail = (body.message as string | string[]) ?? exception.message;
        errorCode = (body.error as string) ?? undefined;
      }
    } else {
      this.logger.error(
        `Unhandled error on ${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response
      .status(status)
      .type('application/problem+json')
      .json({
        type: 'about:blank',
        title: STATUS_CODES[status] ?? 'Error',
        status,
        detail,
        instance: request.url,
        ...(errorCode ? { error: errorCode } : {}),
        message: detail,
        timestamp: new Date().toISOString(),
      });
  }
}
