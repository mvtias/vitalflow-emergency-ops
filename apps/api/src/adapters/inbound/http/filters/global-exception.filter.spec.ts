import { ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common';
import { InvalidTimestampError } from '../../../../domain/errors';
import { GlobalExceptionFilter } from './global-exception.filter';

describe('GlobalExceptionFilter', () => {
  const filter = new GlobalExceptionFilter();

  function createHost(exceptionPath = '/api/health') {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const request = {
      url: exceptionPath,
      method: 'GET',
      headers: { 'x-correlation-id': 'corr-1' },
    };

    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;

    return { host, response, request };
  }

  it('mapea HttpException a su status y mensaje', () => {
    const { host, response } = createHost();
    filter.catch(new HttpException('boom', HttpStatus.BAD_REQUEST), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'boom',
        correlationId: 'corr-1',
        path: '/api/health',
      }),
    );
  });

  it('mapea un error de dominio a 422 con su código estable (no es una falla del servidor)', () => {
    const { host, response } = createHost('/api/queue?at=2030-02-31T10:00');
    filter.catch(new InvalidTimestampError('2030-02-31T10:00'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 422,
        code: 'INVALID_TIMESTAMP',
        message: expect.stringContaining('2030-02-31T10:00') as unknown,
      }),
    );
  });

  it('mapea errores desconocidos a 500', () => {
    const { host, response } = createHost();
    filter.catch(new Error('unexpected'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Error interno del servidor',
      }),
    );
  });
});
