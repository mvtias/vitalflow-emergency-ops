import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '../../../../domain/errors';
import { CORRELATION_ID_HEADER } from '../middleware/correlation-id.middleware';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const correlationId = String(request.headers[CORRELATION_ID_HEADER] ?? 'unknown');
    // Un error de dominio (p. ej. fecha inexistente o identificador inválido) es una solicitud
    // no procesable, no una falla del servidor: 422 con su código estable.
    const status = domainStatus(exception);

    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : undefined;

    const message =
      exception instanceof DomainError
        ? exception.message
        : typeof exceptionResponse === 'string'
          ? exceptionResponse
          : typeof exceptionResponse === 'object' &&
              exceptionResponse !== null &&
              'message' in exceptionResponse
            ? (exceptionResponse as { message: string | string[] }).message
            : 'Error interno del servidor';

    this.logger.error(
      {
        correlationId,
        path: request.url,
        method: request.method,
        status,
        err: exception instanceof Error ? exception.message : String(exception),
      },
      'Solicitud fallida',
    );

    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      correlationId,
      message,
      ...(exception instanceof DomainError ? { code: exception.code } : {}),
    });
  }
}

function domainStatus(exception: unknown): number {
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }
  return exception instanceof DomainError
    ? HttpStatus.UNPROCESSABLE_ENTITY
    : HttpStatus.INTERNAL_SERVER_ERROR;
}
