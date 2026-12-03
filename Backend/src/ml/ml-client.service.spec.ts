import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MlClientService } from './ml-client.service';

describe('MlClientService error mapping', () => {
  const config = { get: (_key: string, fallback?: unknown) => fallback } as unknown as ConfigService;
  const client = new MlClientService(config);
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const codeFor = async (response: Response | Error) => {
    if (response instanceof Error) fetchMock.mockRejectedValue(response);
    else fetchMock.mockResolvedValue(response);
    try {
      await client.getRecipe(1);
    } catch (error) {
      const http = error as { getStatus(): number; getResponse(): { code: string } };
      return [http.getStatus(), http.getResponse().code];
    }
    return null;
  };
  const reply = (status: number, body: string) => new Response(body, { status });

  it('asks the user to wait only while the ML service is loading', async () => {
    expect(await codeFor(reply(503, '{"status":"loading"}'))).toEqual([503, 'ml_loading']);
    expect(await codeFor(reply(503, 'not json'))).toEqual([503, 'ml_loading']);
    expect(await codeFor(reply(503, 'null'))).toEqual([503, 'ml_loading']);
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it('reports a failed load as unavailable and logs it', async () => {
    expect(await codeFor(reply(503, '{"error":"engine_unavailable","status":"failed"}')))
      .toEqual([503, 'ml_unavailable']);
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
  });

  it('keeps the other mappings', async () => {
    expect(await codeFor(new TypeError('connection refused'))).toEqual([503, 'ml_unavailable']);
    expect(await codeFor(reply(500, '{}'))).toEqual([502, 'ml_error']);
    expect(await codeFor(reply(404, '{}'))).toEqual([404, 'recipe_not_found']);
  });

  it('status(): ready, loading, failed, and unreachable for anything else', async () => {
    const statusFor = async (response: Response | Error) => {
      if (response instanceof Error) fetchMock.mockRejectedValue(response);
      else fetchMock.mockResolvedValue(response);
      return client.status();
    };
    expect(await statusFor(reply(200, '{"status":"ready","recipes":517985}')))
      .toEqual({ status: 'ready', recipes: 517985 });
    expect(await statusFor(reply(200, '{"status":"ready"}'))).toEqual({ status: 'ready', recipes: null });
    expect(await statusFor(reply(503, '{"status":"loading"}'))).toEqual({ status: 'loading', recipes: null });
    expect(await statusFor(reply(503, '{"status":"failed"}'))).toEqual({ status: 'failed', recipes: null });
    for (const other of [
      new TypeError('connection refused'), reply(200, 'null'), reply(200, '<html>'),
      reply(503, '{}'), reply(500, '{"status":"ready"}'),
    ]) {
      expect(await statusFor(other)).toEqual({ status: 'unreachable', recipes: null });
    }
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:8001/health');
  });
});
