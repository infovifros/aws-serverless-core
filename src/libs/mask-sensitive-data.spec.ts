import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {maskSensitiveData} from './mask-sensitive-data';

const MASK = '***MASKED***';

describe('maskSensitiveData', () => {
  it('hides credentials at any depth, whatever the case or separators of the key', () => {
    const event = {
      rawQueryString: 'token=abc',
      cookies: ['session=abc'],
      headers: {Authorization: 'Bearer abc', 'x-user-token': 'abc', 'X-Api-Key': 'k', host: 'api'},
      body: {newPassword: 'Str0ng!', refresh_token: 'r', items: [{client_secret: 's', name: 'ok'}]},
    };

    assert.deepEqual(maskSensitiveData(event), {
      rawQueryString: MASK,
      cookies: MASK,
      headers: {Authorization: MASK, 'x-user-token': MASK, 'X-Api-Key': MASK, host: 'api'},
      body: {newPassword: MASK, refresh_token: MASK, items: [{client_secret: MASK, name: 'ok'}]},
    });
  });

  it('does not modify the original', () => {
    const request = {password: 'shhh'};
    maskSensitiveData(request);
    assert.equal(request.password, 'shhh');
  });

  it('keeps an empty credential visible as empty', () => {
    assert.deepEqual(maskSensitiveData({token: undefined, secret: ''}), {token: undefined, secret: ''});
  });

  it('hides a one-time code but not an error code', () => {
    assert.deepEqual(maskSensitiveData({code: '123456'}), {code: MASK});
    assert.deepEqual(maskSensitiveData([{code: 'P2002'}, {code: 42}]), [{code: 'P2002'}, {code: 42}]);
  });

  it('masks an email or phone number only when it is text', () => {
    assert.deepEqual(maskSensitiveData({Email: 'joseph@example.com', phone_number: '+34612345678'}), {
      Email: 'jo*******ph@example.com',
      phone_number: '****5678',
    });
    assert.deepEqual(maskSensitiveData({email: {verified: true}, phoneNumber: 12}), {
      email: {verified: true},
      phoneNumber: 12,
    });
  });

  it('keeps what explains an error, and drops the request an HTTP client attached to it', () => {
    const cause = Object.assign(new Error('socket closed'), {code: 'ECONNRESET'});
    const error = Object.assign(new Error('Request failed'), {
      cause,
      status: 401,
      config: {data: 'client_secret=top-secret'},
    });

    const {error: described} = maskSensitiveData({error}) as {error: Record<string, unknown>};

    assert.equal(described.message, 'Request failed');
    assert.equal(described.statusCode, 401);
    assert.match(described.stack as string, /Request failed/);
    assert.equal((described.cause as Record<string, unknown>).code, 'ECONNRESET');
    assert.doesNotMatch(JSON.stringify(described), /top-secret/);
  });

  it('survives circular references, in objects and in error causes', () => {
    const node: Record<string, unknown> = {name: 'loop'};
    node.self = node;
    assert.deepEqual(maskSensitiveData(node), {name: 'loop', self: '[Circular]'});

    const error: Error & {cause?: unknown} = new Error('loop');
    error.cause = error;
    assert.equal((maskSensitiveData(error) as {cause: unknown}).cause, '[Circular]');
  });

  it('stops at a very deep object', () => {
    let deep: Record<string, unknown> = {token: 'x'};
    for (let level = 0; level < 15; level++) deep = {deep};
    assert.match(JSON.stringify(maskSensitiveData(deep)), /\[Object\]/);
  });

  it('writes dates as dates, and the size of binary data and collections instead of their content', () => {
    const detail = {date: new Date(0), file: Buffer.from('abc'), map: new Map([['token', 'x']]), set: new Set([1])};

    assert.deepEqual(maskSensitiveData(detail), {
      date: '1970-01-01T00:00:00.000Z',
      file: '[Buffer: 3 bytes]',
      map: '[Map: 1 entries]',
      set: '[Set: 1 entries]',
    });
  });

  it('returns primitives untouched', () => {
    assert.equal(maskSensitiveData(null), null);
    assert.equal(maskSensitiveData('text'), 'text');
  });
});
