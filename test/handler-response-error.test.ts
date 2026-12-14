import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {HandlerError, HandlerResponse} from '../src/libs/base-handle.class';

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
