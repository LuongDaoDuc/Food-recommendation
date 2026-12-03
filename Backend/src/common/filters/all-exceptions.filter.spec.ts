import {
  ArgumentsHost,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AllExceptionsFilter, flattenValidationErrors, validationException } from './all-exceptions.filter';

function run(exception: unknown) {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({ getResponse: () => ({ status }) }),
  } as unknown as ArgumentsHost;
  const filter = new AllExceptionsFilter();
  (filter as unknown as { logger: { error: jest.Mock } }).logger = { error: jest.fn() };
  filter.catch(exception, host);
  return { status: (status.mock.calls[0] as unknown[])[0], body: json.mock.calls[0][0] };
}

describe('AllExceptionsFilter', () => {
  it('forwards the reason of 4xx errors', () => {
    const { status, body } = run(new UnprocessableEntityException('Goal lose_weight is not available for Underweight.'));
    expect(status).toBe(422);
    expect(body.error).toEqual({
      code: 'unprocessable_entity',
      message: 'Goal lose_weight is not available for Underweight.',
    });
  });

  it('uses the status name when no reason is given', () => {
    expect(run(new NotFoundException()).body.error).toEqual({ code: 'not_found', message: 'Not Found' });
  });

  it('keeps 5xx generic, without the thrown message', () => {
    const service = run(new ServiceUnavailableException('database host db.internal:5432 refused'));
    expect(service.body.error).toEqual({ code: 'service_unavailable', message: 'Service Unavailable' });
    const coded = run(new ServiceUnavailableException({ code: 'ml_loading', message: 'internal detail' }));
    expect(coded.body.error).toEqual({ code: 'ml_loading', message: 'Service Unavailable' });
    const badCode = run(new ServiceUnavailableException({ code: 'Has Spaces!', message: 'x' }));
    expect(badCode.body.error.code).toBe('service_unavailable');
    const crash = run(new Error('secret stack detail'));
    expect(crash.status).toBe(500);
    expect(JSON.stringify(crash.body)).not.toContain('secret');
  });

  it('returns field-level validation details', () => {
    const errors = [
      { property: 'age', constraints: { min: 'age must not be less than 18' }, children: [] },
      {
        property: 'range',
        children: [{ property: 'min', constraints: { isInt: 'min must be an integer number' }, children: [] }],
      },
    ];
    expect(flattenValidationErrors(errors as never)).toEqual([
      { field: 'age', messages: ['age must not be less than 18'], rules: ['min'] },
      { field: 'range.min', messages: ['min must be an integer number'], rules: ['isInt'] },
    ]);
    const { status, body } = run(validationException(errors as never));
    expect(status).toBe(400);
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details).toHaveLength(2);
  });
});
