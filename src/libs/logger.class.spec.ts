import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {Logger} from './logger.class';
import {consoleCalls, silenceConsole} from '../testing/test-helpers';

describe('Logger', () => {
  silenceConsole();
  const logger = new Logger();

  it('writes each level to its own console method with an upper-case prefix', () => {
    logger.debug('debug message');
    logger.info('info message');
    logger.warn('warn message');
    logger.error('error message');

    assert.deepEqual(consoleCalls('debug'), [['DEBUG debug message']]);
    assert.deepEqual(consoleCalls('info'), [['INFO info message']]);
    assert.deepEqual(consoleCalls('warn'), [['WARN warn message']]);
    assert.deepEqual(consoleCalls('error'), [['ERROR error message']]);
  });

  it('serialises a single detail as JSON, including nested objects', () => {
    logger.info('nested', {order: {lines: [{sku: 'A1', quantity: 2}]}});

    const [prefix, detail] = consoleCalls('info')[0];
    assert.equal(prefix, 'INFO nested');
    assert.deepEqual(JSON.parse(detail as string), {order: {lines: [{sku: 'A1', quantity: 2}]}});
  });

  it('serialises several details as a JSON array', () => {
    logger.info('several', {first: 1}, 'second');

    assert.deepEqual(JSON.parse(consoleCalls('info')[0][1] as string), [{first: 1}, 'second']);
  });

  it('masks password, email and phoneNumber at any depth', () => {
    logger.info('sensitive', {
      password: 'hunter2',
      user: {email: 'joseramos@example.com', phoneNumber: '+34612345678'},
      contacts: [{email: 'abc@example.com'}, {email: 'ab@example.com'}],
    });

    assert.deepEqual(JSON.parse(consoleCalls('info')[0][1] as string), {
      password: '***MASKED***',
      user: {email: 'jo*******os@example.com', phoneNumber: '****5678'},
      contacts: [{email: 'a*******c@example.com'}, {email: '***@example.com'}],
    });
  });

  it('leaves short phone numbers and empty emails untouched', () => {
    logger.info('short', {phoneNumber: '1234', email: ''});

    assert.deepEqual(JSON.parse(consoleCalls('info')[0][1] as string), {phoneNumber: '1234', email: ''});
  });

  it('logs an undefined detail', () => {
    logger.info('nothing', undefined);

    assert.deepEqual(consoleCalls('info')[0], ['INFO nothing', 'undefined']);
  });

  it('serialises Error instances with name, message and stack', () => {
    logger.error('failed', new TypeError('boom'));

    const serialisedError = JSON.parse(consoleCalls('error')[0][1] as string) as Record<string, string>;
    assert.equal(serialisedError.name, 'TypeError');
    assert.equal(serialisedError.message, 'boom');
    assert.match(serialisedError.stack, /TypeError: boom/);
  });

  it('serialises an Error nested inside an object', () => {
    logger.error('failed', {error: new Error('nested boom')});

    const detail = JSON.parse(consoleCalls('error')[0][1] as string) as {error: {message: string}};
    assert.equal(detail.error.message, 'nested boom');
  });

  it('truncates details longer than 10,000 characters and says how much was dropped', () => {
    logger.info('large', {blob: 'x'.repeat(20_000)});

    const detail = consoleCalls('info')[0][1] as string;
    assert.match(detail, /truncated — 10011 additional bytes omitted/);
    assert.ok(detail.length < 10_200);
  });

  it('does not throw on circular references', () => {
    const circular: Record<string, unknown> = {name: 'loop'};
    circular.self = circular;

    assert.doesNotThrow(() => logger.info('circular', circular));
    assert.deepEqual(JSON.parse(consoleCalls('info')[0][1] as string), {name: 'loop', self: '[Circular]'});
  });

  it('logs an object in full when it merely appears twice', () => {
    const shared = {id: 1};

    logger.info('shared', {first: shared, second: shared, list: [shared]});

    assert.deepEqual(JSON.parse(consoleCalls('info')[0][1] as string), {
      first: {id: 1},
      second: {id: 1},
      list: [{id: 1}],
    });
  });

  it('falls back to a fixed message when a detail cannot be serialised', () => {
    logger.info('bigint', {total: BigInt(10)});

    assert.match(consoleCalls('info')[0][1] as string, /unable to serialise log detail/);
  });
});
