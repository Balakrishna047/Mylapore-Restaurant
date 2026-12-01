import { ExceptionFilter, Catch, ArgumentsHost, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Response, Request } from 'express';
import { randomUUID } from 'crypto';

/**
 * HttpExceptions keep their status and message. Request validation (Zod) is a 400 with the field issues.
 * Anything else is an internal error: the real message (which can contain SQL, Prisma or provider details)
 * is logged server-side with an error id, and the client only gets a generic message plus that id.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: any = 'Internal Server Error';
    let errorId: string | undefined;

    const cleanPath = (request.url || '').split('?')[0] || '/';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      message = typeof res === 'object' && (res as any).message ? (res as any).message : res;
    } else if (exception instanceof Error && exception.name === 'ZodError' && Array.isArray((exception as any).issues)) {
      status = HttpStatus.BAD_REQUEST;
      message = (exception as any).issues.map((i: any) => `${(i.path || []).join('.') || 'body'}: ${i.message}`);
    } else {
      errorId = randomUUID();
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`[${errorId}] [req ${(request as any).requestId}] ${request.method} ${cleanPath}: ${err.message}`, err.stack);
      message = 'Something went wrong on our side. Please try again.';
    }

    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: cleanPath,
      ...((request as any).requestId ? { requestId: (request as any).requestId } : {}),
      message,
      ...(errorId ? { errorId } : {})
    });
  }
}
