import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it, mock} from 'node:test';
import {gunzipSync} from 'node:zlib';
import {PublishCommand} from '@aws-sdk/client-sns';

import {APIAsyncHandler, APIHandler, EventSQSHandler, HandlerError, HandlerResponse} from './base-handle.class';
import {LambdaResponseLogger, Resources} from '../interfaces/handler.interface';
import * as compressModule from './compress';
import {Logger} from './logger.class';
import {UUID_PATTERN, buildApiEvent, consoleCalls, silenceConsole} from '../testing/test-helpers';

type LambdaResult = {
  statusCode: number;
  body: string | null;
  headers?: Record<string, string>;
  isBase64Encoded?: boolean;
};
type CapturedRequest = Record<string, unknown> & {headers: Record<string, string>};
type SnsSend = (command: PublishCommand) => Promise<unknown>;

/** Runs an APIHandler whose business function records the request it received. */
async function invokeCapturing(event: Record<string, unknown>, options?: ConstructorParameters<typeof APIHandler>[1]) {
  const receivedArguments: unknown[][] = [];
  const apiHandler = new APIHandler(async (...handlerArguments: unknown[]) => {
    receivedArguments.push(handlerArguments);
    return new HandlerResponse({ok: true});
  }, options);

  const result = (await apiHandler.lambdaHandler(event, {})) as LambdaResult;
  return {result, receivedArguments, request: receivedArguments[0]?.[0] as CapturedRequest | undefined};
}

/** Replaces the SNS client of a handler with a mock and returns it. */
function mockSns(apiHandler: APIHandler, implementation: SnsSend) {
  const sendMock = mock.fn(implementation);
  (apiHandler as unknown as {snsClient: {send: SnsSend}}).snsClient = {send: sendMock};
  return sendMock;
}

describe('APIHandler', () => {
  silenceConsole();

  describe('request parsing', () => {
    it('merges body, path parameters and query string into one request object', async () => {
      const {request} = await invokeCapturing(
        buildApiEvent({
          body: JSON.stringify({name: 'Keyboard', price: 10}),
          pathParameters: {id: 'abc-123', ignored: undefined},
          queryStringParameters: {page: '2', active: 'true', search: 'plain text', skipped: undefined},
        }),
      );

      assert.ok(request);
      assert.equal(request.name, 'Keyboard');
      assert.equal(request.price, 10);
      assert.equal(request.id, 'abc-123');
      assert.equal(request.page, 2, 'numeric query values are JSON-parsed');
      assert.equal(request.active, true, 'boolean query values are JSON-parsed');
      assert.equal(request.search, 'plain text', 'non-JSON query values stay as strings');
      assert.equal('ignored' in request, false);
      assert.equal('skipped' in request, false);
    });

    it('passes the raw event as the second argument and the resource map last', async () => {
      const event = buildApiEvent();
      const {receivedArguments} = await invokeCapturing(event);

      assert.equal(receivedArguments[0][1], event);
      assert.deepEqual(receivedArguments[0][2], {});
    });

    it('works with an event that has no body, parameters or headers', async () => {
      const {request, result} = await invokeCapturing({});

      assert.equal(result.statusCode, 200);
      assert.ok(request);
      assert.match(request.headers['x-transaction-request-id'], UUID_PATTERN);
    });

    it('generates tracing headers when the caller sends none', async () => {
      const {request} = await invokeCapturing(buildApiEvent());

      assert.ok(request);
      assert.match(request.headers['x-transaction-request-id'], UUID_PATTERN);
      assert.match(request.headers['x-tracer-api-request-id'], UUID_PATTERN);
      assert.notEqual(request.headers['x-transaction-request-id'], request.headers['x-tracer-api-request-id']);
      assert.equal(request.headers['x-remote-application-name'], 'REMOTE_APP_NAME not provided');
      assert.equal(request.headers['x-app-name'], 'APP_NAME not provided');
      assert.equal(request.headers['x-app-version'], 'APP_VERSION not provided');
      assert.equal(request.headers['x-user-token'], 'USER_TOKEN not provided');
    });

    it('keeps the tracing headers the caller sends and passes the other headers through', async () => {
      const {request} = await invokeCapturing(
        buildApiEvent({
          headers: {
            host: 'api.example.com',
            'x-transaction-request-id': 'tx-1',
            'x-remote-application-name': 'backoffice',
            'x-app-name': 'ios',
            'x-app-version': '4.2.0',
            'x-user-token': 'token-1',
          },
        }),
      );

      assert.ok(request);
      assert.equal(request.headers['x-transaction-request-id'], 'tx-1');
      assert.equal(request.headers['x-remote-application-name'], 'backoffice');
      assert.equal(request.headers['x-app-name'], 'ios');
      assert.equal(request.headers['x-app-version'], '4.2.0');
      assert.equal(request.headers['x-user-token'], 'token-1');
      assert.equal(request.headers.host, 'api.example.com');
    });
  });

  describe('response', () => {
    async function respondWith(response: unknown, event = buildApiEvent()): Promise<LambdaResult> {
      const apiHandler = new APIHandler(async () => response as HandlerResponse);
      return (await apiHandler.lambdaHandler(event, {})) as LambdaResult;
    }

    it('serialises an object body with the handler status code', async () => {
      const result = await respondWith(new HandlerResponse({id: 7}, 201));

      assert.equal(result.statusCode, 201);
      assert.equal(result.body, JSON.stringify({id: 7}));
      assert.equal(result.headers?.['content-type'], 'application/json');
      assert.equal(result.isBase64Encoded, false);
    });

    it('returns a string body untouched', async () => {
      const result = await respondWith(new HandlerResponse('plain', 202));

      assert.equal(result.statusCode, 202);
      assert.equal(result.body, 'plain');
    });

    it('answers 204 when the body is null, whatever status the handler asked for', async () => {
      const result = await respondWith(new HandlerResponse(null, 200));

      assert.equal(result.statusCode, 204);
      assert.equal(result.body, null);
    });

    it('merges response headers from the options', async () => {
      const options = {headers: {'cache-control': 'no-store'}, logger: LambdaResponseLogger.Hide};
      const result = await respondWith(new HandlerResponse({id: 1}, 200, options as never));

      assert.equal(result.headers?.['cache-control'], 'no-store');
      assert.equal(result.headers?.['content-type'], 'application/json');
    });

    it('gzips the body when the caller accepts gzip', async () => {
      const body = {items: Array.from({length: 30}, (_unused, index) => ({index}))};
      const result = await respondWith(
        new HandlerResponse(body),
        buildApiEvent({headers: {'accept-encoding': 'gzip, deflate, br'}}),
      );

      assert.equal(result.isBase64Encoded, true);
      assert.equal(result.headers?.['content-encoding'], 'gzip');
      assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(result.body as string, 'base64')).toString('utf8')), body);
    });

    it('sends the body uncompressed when gzip fails', async () => {
      const compressMock = mock.method(compressModule, 'compressAndEncodeGzip', async () => {
        throw new Error('zlib is unavailable');
      });

      try {
        const result = await respondWith(new HandlerResponse({id: 1}), buildApiEvent({headers: {'accept-encoding': 'gzip'}}));

        assert.equal(compressMock.mock.callCount(), 1);
        assert.equal(result.isBase64Encoded, false);
        assert.equal(result.headers?.['content-encoding'], undefined);
        assert.deepEqual(JSON.parse(result.body as string), {id: 1});
      } finally {
        compressMock.mock.restore();
      }
    });

    it('does not mark an empty response as gzip', async () => {
      const result = await respondWith(new HandlerResponse(null), buildApiEvent({headers: {'accept-encoding': 'gzip'}}));

      assert.equal(result.statusCode, 204);
      assert.equal(result.isBase64Encoded, false);
      assert.equal(result.headers?.['content-encoding'], undefined);
    });

    it('rejects when the handler does not return a HandlerResponse', async () => {
      await assert.rejects(respondWith({id: 1}), (error: unknown) => {
        assert.ok(error instanceof HandlerError);
        assert.match(error.message, /must return a HandlerResponse instance/);
        return true;
      });
    });
  });

  describe('keep-warm ping', () => {
    for (const headerName of ['X-KEEP-LAMBDA-WARN', 'x-keep-lambda-warn']) {
      it(`returns early for ${headerName} without running the handler`, async () => {
        const {result, receivedArguments} = await invokeCapturing({headers: {[headerName]: 'BBBBBBBBBBBPPPP000'}});

        assert.deepEqual(result, {statusCode: 200, body: ''});
        assert.equal(receivedArguments.length, 0);
      });
    }

    it('runs the handler when the header value is not the expected one', async () => {
      const {receivedArguments} = await invokeCapturing({headers: {'x-keep-lambda-warn': 'something-else'}});

      assert.equal(receivedArguments.length, 1);
    });
  });

  describe('schema validation', () => {
    const schemaValidator = {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'price', 'headers'],
      properties: {
        name: {type: 'string', minLength: 1},
        price: {type: 'number', minimum: 0},
        headers: {type: 'object', additionalProperties: {type: 'string'}},
      },
    };

    it('lets a valid request through, with ordinary HTTP headers present', async () => {
      const {result, request} = await invokeCapturing(buildApiEvent({body: JSON.stringify({name: 'Hub', price: 5})}), {
        schemaValidator,
      });

      assert.equal(result.statusCode, 200);
      assert.equal(request?.name, 'Hub');
    });

    it('coerces types the way AJV is configured to', async () => {
      const {request} = await invokeCapturing(buildApiEvent({body: JSON.stringify({name: 'Hub', price: '12.5'})}), {
        schemaValidator,
      });

      assert.equal(request?.price, 12.5);
    });

    it('answers 409 with every validation error and does not run the handler', async () => {
      const {result, receivedArguments} = await invokeCapturing(buildApiEvent({body: JSON.stringify({price: -1, extra: true})}), {
        schemaValidator,
      });

      assert.equal(result.statusCode, 409);
      const message = JSON.parse(result.body as string) as string;
      assert.match(message, /^Schema Validation Errors /);
      assert.match(message, /must have required property 'name'/);
      assert.match(message, /must be >= 0/);
      assert.match(message, /must NOT have additional properties/);
      assert.equal(receivedArguments.length, 0);
    });
  });

  describe('resources', () => {
    it('injects the requested resources as the last argument', async () => {
      const {receivedArguments} = await invokeCapturing(buildApiEvent(), {
        resourcesToLoad: [Resources.LOGGER, Resources.UUIDV4, Resources.STATUS_CODES, Resources.DYNAMODB],
      });

      const resourceMap = receivedArguments[0][2] as Record<string, unknown>;
      assert.ok(resourceMap[Resources.LOGGER] instanceof Logger);
      assert.match((resourceMap[Resources.UUIDV4] as () => string)(), UUID_PATTERN);
      assert.equal((resourceMap[Resources.STATUS_CODES] as Record<string, number>).NOT_FOUND, 404);
      assert.equal(Resources.DYNAMODB in resourceMap, false);
    });
  });

  describe('errors', () => {
    const previousTopicArn = process.env.SNS_TOPIC_ARN_API_ERROR;
    const previousServiceName = process.env.SERVICE_NAME;

    beforeEach(() => {
      delete process.env.SNS_TOPIC_ARN_API_ERROR;
      delete process.env.SERVICE_NAME;
    });

    afterEach(() => {
      if (previousTopicArn === undefined) delete process.env.SNS_TOPIC_ARN_API_ERROR;
      else process.env.SNS_TOPIC_ARN_API_ERROR = previousTopicArn;
      if (previousServiceName === undefined) delete process.env.SERVICE_NAME;
      else process.env.SERVICE_NAME = previousServiceName;
    });

    function failingHandler(error: unknown): APIHandler {
      return new APIHandler(async () => {
        throw error;
      });
    }

    it('turns a HandlerError into a response with its status code', async () => {
      const apiHandler = failingHandler(new HandlerError('Item not found', 404, false, false));
      const sendMock = mockSns(apiHandler, async () => ({}));

      const result = (await apiHandler.lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.deepEqual(result, {statusCode: 404, body: JSON.stringify('Item not found')});
      assert.equal(sendMock.mock.callCount(), 0);
    });

    it('handles ValidationError and MongoServerError by name, defaulting to 500', async () => {
      const validationError = Object.assign(new Error('name is required'), {name: 'ValidationError'});
      const result = (await failingHandler(validationError).lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.deepEqual(result, {statusCode: 500, body: JSON.stringify('name is required')});
    });

    it('re-throws errors it does not know', async () => {
      const unknownError = new RangeError('unexpected');

      await assert.rejects(failingHandler(unknownError).lambdaHandler(buildApiEvent(), {}), unknownError);
    });

    it('does not publish an alert when no topic is configured', async () => {
      const apiHandler = failingHandler(new HandlerError('boom'));
      const sendMock = mockSns(apiHandler, async () => ({}));

      const result = (await apiHandler.lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.equal(result.statusCode, 500);
      assert.equal(sendMock.mock.callCount(), 0);
    });

    it('does not publish an alert when the error opts out', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const apiHandler = failingHandler(new HandlerError('expected', 400, false, false));
      const sendMock = mockSns(apiHandler, async () => ({}));

      await apiHandler.lambdaHandler(buildApiEvent(), {});

      assert.equal(sendMock.mock.callCount(), 0);
    });

    it('publishes an alert with the event, redacting the authorization header and base64 body', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      process.env.SERVICE_NAME = 'unit-test-service';
      const apiHandler = failingHandler(new HandlerError('boom', 502));
      const sendMock = mockSns(apiHandler, async () => ({MessageId: 'm-1'}));

      const result = (await apiHandler.lambdaHandler(
        buildApiEvent({
          headers: {authorization: 'Bearer secret-token', host: 'api.example.com'},
          body: JSON.stringify({base64: 'AAAA', fileName: 'photo.png'}),
        }),
        {},
      )) as LambdaResult;

      assert.equal(result.statusCode, 502);
      assert.equal(sendMock.mock.callCount(), 1);

      const publishCommand = sendMock.mock.calls[0].arguments[0];
      assert.ok(publishCommand instanceof PublishCommand);
      assert.equal(publishCommand.input.TopicArn, 'arn:aws:sns:us-east-1:000000000000:errors');
      assert.equal(publishCommand.input.Subject, 'HandlerError — unhandled exception alert');

      const alert = JSON.parse(publishCommand.input.Message as string) as Record<string, unknown>;
      assert.equal(alert.message, 'boom');
      assert.equal(alert.name, 'HandlerError');
      assert.equal(alert.statusCode, 502);
      assert.equal(alert.projectName, 'unit-test-service');
      assert.match(alert.stack as string, /HandlerError: boom/);

      const alertedEvent = JSON.parse(alert.event as string) as {
        headers: Record<string, string>;
        body: Record<string, string>;
      };
      assert.equal(alertedEvent.headers.authorization, '***MASKED***');
      assert.equal(alertedEvent.headers.host, 'api.example.com');
      assert.deepEqual(alertedEvent.body, {base64: '<redacted>', fileName: 'photo.png'});
      assert.doesNotMatch(publishCommand.input.Message as string, /secret-token|AAAA/);
    });

    it('leaves no credential in the alert, wherever the request carries it', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const apiHandler = failingHandler(new HandlerError('boom'));
      const sendMock = mockSns(apiHandler, async () => ({}));

      await apiHandler.lambdaHandler(
        buildApiEvent({
          headers: {Authorization: 'Bearer leak-1', 'x-user-token': 'leak-2'},
          body: JSON.stringify({user: 'ana', password: 'leak-3'}),
          queryStringParameters: {token: 'leak-4'},
          rawQueryString: 'token=leak-4',
        }),
        {},
      );

      const message = sendMock.mock.calls[0].arguments[0].input.Message as string;
      assert.doesNotMatch(message, /leak-/);
      assert.match(message, /ana/);
    });

    it('sends nothing of a body that is not JSON, and still answers', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const sqsHandler = new EventSQSHandler(async () => new HandlerResponse({}));
      const sendMock = mockSns(sqsHandler as unknown as APIHandler, async () => ({}));

      const result = (await sqsHandler.lambdaHandler({body: 'password=leak'}, {})) as LambdaResult;

      assert.equal(result.statusCode, 400);
      assert.doesNotMatch(sendMock.mock.calls[0].arguments[0].input.Message as string, /leak/);
    });

    it('still answers the caller when the shortened alert fails too', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const apiHandler = failingHandler(new HandlerError('boom', 503));
      const sendMock = mockSns(apiHandler, async () => {
        throw {Message: 'Invalid parameter: Message too long'};
      });

      const result = (await apiHandler.lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.equal(result.statusCode, 503);
      assert.equal(sendMock.mock.callCount(), 2);
    });

    it('sends the response headers of the error', async () => {
      const error = new HandlerError('Busy', 429, false, false, {'Retry-After': '30'});

      const result = (await failingHandler(error).lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.deepEqual(result, {statusCode: 429, body: JSON.stringify('Busy'), headers: {'Retry-After': '30'}});
    });

    it('logs a server fault as an error with its stack, and a client error as a warning without it', async () => {
      await failingHandler(new HandlerError('Not found', 404)).lambdaHandler(buildApiEvent(), {});
      assert.equal(consoleCalls('error').length, 0);
      const [warning] = consoleCalls('warn').map((call) => JSON.parse(call[1] as string) as Record<string, unknown>);
      assert.deepEqual(warning, {statusCode: 404, name: 'HandlerError', message: 'Not found'});

      await failingHandler(new HandlerError('Database down', 500)).lambdaHandler(buildApiEvent(), {});
      assert.match(consoleCalls('error')[0][1] as string, /Database down.*stack/);
    });

    it('gives load() the event and the context', async () => {
      const received: unknown[] = [];
      class ConfiguredHandler extends APIHandler {
        protected async load(...loadArguments: unknown[]): Promise<void> {
          received.push(...loadArguments);
        }
      }
      const event = buildApiEvent();
      const context = {awsRequestId: 'request-1'};

      await new ConfiguredHandler(async () => new HandlerResponse({})).lambdaHandler(event, context);

      assert.deepEqual(received, [event, context]);
    });

    it('omits the stack from the alert when the error did not capture one', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const apiHandler = failingHandler(new HandlerError('no stack', 500, false, true));
      const sendMock = mockSns(apiHandler, async () => ({}));

      await apiHandler.lambdaHandler(buildApiEvent(), {});

      const alert = JSON.parse(sendMock.mock.calls[0].arguments[0].input.Message as string) as Record<string, unknown>;
      assert.equal('stack' in alert, false);
      assert.equal(alert.projectName, 'SERVICE_NAME env variable not set');
    });

    it('retries once with a short message when SNS says the alert is too long', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const apiHandler = failingHandler(new HandlerError('boom'));
      let attempt = 0;
      const sendMock = mockSns(apiHandler, async () => {
        attempt += 1;
        if (attempt === 1) throw {Message: 'Invalid parameter: Message too long'};
        return {MessageId: 'm-2'};
      });

      const result = (await apiHandler.lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.equal(result.statusCode, 500);
      assert.equal(sendMock.mock.callCount(), 2);
      assert.match(sendMock.mock.calls[1].arguments[0].input.Message as string, /payload too large/);
    });

    it('still answers the caller when publishing the alert fails', async () => {
      process.env.SNS_TOPIC_ARN_API_ERROR = 'arn:aws:sns:us-east-1:000000000000:errors';
      const apiHandler = failingHandler(new HandlerError('boom', 503));
      const sendMock = mockSns(apiHandler, async () => {
        throw new Error('SNS is down');
      });

      const result = (await apiHandler.lambdaHandler(buildApiEvent(), {})) as LambdaResult;

      assert.equal(result.statusCode, 503);
      assert.equal(sendMock.mock.callCount(), 1);
    });
  });
});

describe('APIAsyncHandler', () => {
  silenceConsole();

  it('tells Lambda not to wait for the event loop and then behaves like APIHandler', async () => {
    const context = {callbackWaitsForEmptyEventLoop: true};
    const asyncHandler = new APIAsyncHandler(async (request: {id: string}) => new HandlerResponse({id: request.id}));

    const result = (await asyncHandler.lambdaHandler(buildApiEvent({pathParameters: {id: 'abc'}}), context)) as LambdaResult;

    assert.equal(context.callbackWaitsForEmptyEventLoop, false);
    assert.equal(result.body, JSON.stringify({id: 'abc'}));
  });
});

function buildSqsEvent(bodies: string[]): Record<string, unknown> {
  return {Records: bodies.map((body, index) => ({messageId: `message-${index + 1}`, body}))};
}

async function invokeSqs(event: Record<string, unknown>, options?: ConstructorParameters<typeof EventSQSHandler>[1]) {
  const receivedArguments: unknown[][] = [];
  const sqsHandler = new EventSQSHandler(async (...handlerArguments: unknown[]) => {
    receivedArguments.push(handlerArguments);
    return new HandlerResponse({processed: (handlerArguments[0] as unknown[]).length});
  }, options);

  const result = (await sqsHandler.lambdaHandler(event, {})) as LambdaResult;
  return {result, receivedArguments};
}

describe('EventSQSHandler', () => {
  silenceConsole();

  it('parses every record body and adds its messageId', async () => {
    const event = buildSqsEvent([JSON.stringify({orderId: 'o-1'}), JSON.stringify({orderId: 'o-2'})]);
    const {result, receivedArguments} = await invokeSqs(event, {resourcesToLoad: [Resources.STATUS_CODES]});

    assert.deepEqual(receivedArguments[0][0], [
      {orderId: 'o-1', messageId: 'message-1'},
      {orderId: 'o-2', messageId: 'message-2'},
    ]);
    assert.equal(receivedArguments[0][1], event);
    assert.ok((receivedArguments[0][2] as Record<string, unknown>)[Resources.STATUS_CODES]);
    assert.equal(result.body, JSON.stringify({processed: 2}));
  });

  it('answers 400 when the event has no Records array', async () => {
    const {result, receivedArguments} = await invokeSqs({});

    assert.equal(result.statusCode, 400);
    assert.equal(result.body, JSON.stringify('SQS event must contain a Records array'));
    assert.equal(receivedArguments.length, 0);
  });

  it('rejects the whole batch with 400 when one record is not JSON', async () => {
    const {result, receivedArguments} = await invokeSqs(buildSqsEvent([JSON.stringify({orderId: 'o-1'}), 'not json']));

    assert.equal(result.statusCode, 400);
    assert.match(result.body as string, /Failed to parse SQS record body for message message-2/);
    assert.equal(receivedArguments.length, 0);
  });

  it('validates the parsed records against the schema', async () => {
    const schemaValidator = {
      type: 'array',
      items: {type: 'object', required: ['orderId'], properties: {orderId: {type: 'string'}}},
    };

    const valid = await invokeSqs(buildSqsEvent([JSON.stringify({orderId: 'o-1'})]), {schemaValidator});
    assert.equal(valid.result.statusCode, 200);

    const invalid = await invokeSqs(buildSqsEvent([JSON.stringify({total: 3})]), {schemaValidator});
    assert.equal(invalid.result.statusCode, 409);
    assert.match(invalid.result.body as string, /must have required property 'orderId'/);
    assert.equal(invalid.receivedArguments.length, 0);
  });
});

describe('HandlerResponse', () => {
  it('defaults to 200 and no options', () => {
    const response = new HandlerResponse({id: 1});

    assert.deepEqual(response.body, {id: 1});
    assert.equal(response.statusCode, 200);
    assert.equal(response.options, undefined);
  });

  it('keeps the status code it is given', () => {
    assert.equal(new HandlerResponse('created', 201).statusCode, 201);
  });
});

describe('HandlerError', () => {
  it('defaults to 500, with stack capture and alerting on', () => {
    const error = new HandlerError('something broke');

    assert.ok(error instanceof Error);
    assert.equal(error.name, 'HandlerError');
    assert.equal(error.message, 'something broke');
    assert.equal(error.statusCode, 500);
    assert.equal(error.captureStackTraceFlag, true);
    assert.equal(error.alertFlag, true);
  });

  it('serialises a structured message to JSON', () => {
    const error = new HandlerError({errorKey: 'ITEM_NOT_FOUND', errorMessage: 'Item not found'}, 404);

    assert.deepEqual(JSON.parse(error.message), {errorKey: 'ITEM_NOT_FOUND', errorMessage: 'Item not found'});
    assert.equal(error.statusCode, 404);
  });

  it('records the stack and alert flags it is given', () => {
    const error = new HandlerError('validation', 409, false, false);

    assert.equal(error.captureStackTraceFlag, false);
    assert.equal(error.alertFlag, false);
  });
});
