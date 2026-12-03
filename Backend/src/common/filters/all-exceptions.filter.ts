import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  ValidationError,
} from '@nestjs/common';
import { Response } from 'express';
import { STATUS_CODES } from 'node:http';

export interface FieldError {
  field: string;
  messages: string[];
  /** class-validator rule names (isInt, max, …), so clients can word the message themselves. */
  rules: string[];
}

/** Flatten class-validator errors (nested DTOs use dotted paths). */
export function flattenValidationErrors(errors: ValidationError[], prefix = ''): FieldError[] {
  const out: FieldError[] = [];
  for (const error of errors) {
    const field = prefix ? `${prefix}.${error.property}` : error.property;
    if (error.constraints) {
      out.push({ field, messages: Object.values(error.constraints), rules: Object.keys(error.constraints) });
    }
    if (error.children?.length) {
      out.push(...flattenValidationErrors(error.children, field));
    }
  }
  return out;
}

/** ValidationPipe exceptionFactory: field names and rule messages, never the submitted values. */
export function validationException(errors: ValidationError[]): BadRequestException {
  return new BadRequestException({
    code: 'validation_failed',
    message: 'Validation failed.',
    details: flattenValidationErrors(errors),
  });
}

function statusCode(name: number): string {
  return (STATUS_CODES[name] ?? 'error').toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '');
}

/**
 * Error body: { statusCode, error: { code, message, details? }, timestamp }.
 * 4xx carry the reason given by the code that threw (the web shows it);
 * 5xx stay generic and are logged without request data.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const isServerError = status >= HttpStatus.INTERNAL_SERVER_ERROR;

    if (isServerError) {
      const errorType = exception instanceof Error ? exception.name : typeof exception;
      const stackFrames =
        exception instanceof Error ? (exception.stack?.split('\n').slice(1).join('\n') ?? '') : '';
      this.logger.error(`Unhandled exception type=${errorType}${stackFrames ? `\n${stackFrames}` : ''}`);
    }

    const error: { code: string; message: string; details?: unknown } = {
      code: statusCode(status),
      // 500 keeps the wording of the previous contract.
      message: status === 500 ? 'Internal server error' : (STATUS_CODES[status] ?? 'Request failed'),
    };
    // A 5xx keeps its generic message, but a deliberate HttpException may name
    // its cause with a code (ml_loading, ml_unavailable …) for the client.
    if (isServerError && status !== 500 && exception instanceof HttpException) {
      const body = exception.getResponse();
      const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
      if (typeof code === 'string' && /^[a-z0-9_]{1,64}$/.test(code)) error.code = code;
    }
    if (!isServerError && exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'string') {
        error.message = body;
      } else if (body && typeof body === 'object') {
        const { code, message, details } = body as { code?: unknown; message?: unknown; details?: unknown };
        if (typeof code === 'string') error.code = code;
        if (typeof message === 'string') error.message = message;
        if (Array.isArray(message)) {
          error.message = message.map(String).join('; ');
        }
        if (details !== undefined) error.details = details;
      }
    }

    response.status(status).json({ statusCode: status, error, timestamp: new Date().toISOString() });
  }
}
