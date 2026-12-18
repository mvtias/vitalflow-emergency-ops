import type { NextFunction, Request, Response } from 'express';
import { CORRELATION_ID_HEADER, CorrelationIdMiddleware } from './correlation-id.middleware';

describe('CorrelationIdMiddleware', () => {
  it('reutiliza un correlation id entrante', () => {
    const middleware = new CorrelationIdMiddleware();
    const req = {
      header: jest.fn().mockReturnValue('incoming-id'),
      headers: {} as Record<string, string>,
    };
    const res = {
      setHeader: jest.fn(),
    };
    const next = jest.fn() as NextFunction;

    middleware.use(req as unknown as Request, res as unknown as Response, next);

    expect(req.headers[CORRELATION_ID_HEADER]).toBe('incoming-id');
    expect(res.setHeader).toHaveBeenCalledWith(CORRELATION_ID_HEADER, 'incoming-id');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('genera un correlation id cuando falta', () => {
    const middleware = new CorrelationIdMiddleware();
    const req = {
      header: jest.fn().mockReturnValue(undefined),
      headers: {} as Record<string, string>,
    };
    const res = {
      setHeader: jest.fn(),
    };
    const next = jest.fn() as NextFunction;

    middleware.use(req as unknown as Request, res as unknown as Response, next);

    expect(req.headers[CORRELATION_ID_HEADER]).toEqual(expect.any(String));
    expect(String(req.headers[CORRELATION_ID_HEADER]).length).toBeGreaterThan(0);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
