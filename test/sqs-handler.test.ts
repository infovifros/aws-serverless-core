import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {EventSQSHandler, HandlerResponse} from '../src/libs/base-handle.class';
import {Resources} from '../src/interfaces/handler.interface';
import {silenceConsole} from './helpers';

type LambdaResult = {statusCode: number; body: string | null};

function buildSqsEvent(bodies: string[]): Record<string, unknown> {
  return {Records: bodies.map((body, index) => ({messageId: `message-${index + 1}`, body}))};
}

async function invoke(event: Record<string, unknown>, options?: ConstructorParameters<typeof EventSQSHandler>[1]) {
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
    const {result, receivedArguments} = await invoke(event, {resourcesToLoad: [Resources.STATUS_CODES]});

    assert.deepEqual(receivedArguments[0][0], [
      {orderId: 'o-1', messageId: 'message-1'},
      {orderId: 'o-2', messageId: 'message-2'},
    ]);
    assert.equal(receivedArguments[0][1], event);
    assert.ok((receivedArguments[0][2] as Record<string, unknown>)[Resources.STATUS_CODES]);
    assert.equal(result.body, JSON.stringify({processed: 2}));
  });

  it('answers 400 when the event has no Records array', async () => {
    const {result, receivedArguments} = await invoke({});

    assert.equal(result.statusCode, 400);
    assert.equal(result.body, JSON.stringify('SQS event must contain a Records array'));
    assert.equal(receivedArguments.length, 0);
  });

  it('rejects the whole batch with 400 when one record is not JSON', async () => {
    const {result, receivedArguments} = await invoke(buildSqsEvent([JSON.stringify({orderId: 'o-1'}), 'not json']));

    assert.equal(result.statusCode, 400);
    assert.match(result.body as string, /Failed to parse SQS record body for message message-2/);
    assert.equal(receivedArguments.length, 0);
  });

  it('validates the parsed records against the schema', async () => {
    const schemaValidator = {
      type: 'array',
      items: {type: 'object', required: ['orderId'], properties: {orderId: {type: 'string'}}},
    };

    const valid = await invoke(buildSqsEvent([JSON.stringify({orderId: 'o-1'})]), {schemaValidator});
    assert.equal(valid.result.statusCode, 200);

    const invalid = await invoke(buildSqsEvent([JSON.stringify({total: 3})]), {schemaValidator});
    assert.equal(invalid.result.statusCode, 409);
    assert.match(invalid.result.body as string, /must have required property 'orderId'/);
    assert.equal(invalid.receivedArguments.length, 0);
  });
});
