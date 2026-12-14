import {afterEach, beforeEach, mock} from 'node:test';

export type ConsoleLevel = 'debug' | 'info' | 'warn' | 'error';

const CONSOLE_LEVELS: ConsoleLevel[] = ['debug', 'info', 'warn', 'error'];

/**
 * Replaces the four console methods the Logger writes to with silent mocks for the duration of each
 * test, so test output stays readable, and restores every mock afterwards.
 */
export function silenceConsole(): void {
  beforeEach(() => {
    for (const level of CONSOLE_LEVELS) {
      mock.method(console, level, () => undefined);
    }
  });

  afterEach(() => {
    mock.restoreAll();
  });
}

/** Arguments of every call made to `console[level]` since the last `silenceConsole` reset. */
export function consoleCalls(level: ConsoleLevel): unknown[][] {
  // eslint-disable-next-line no-console
  const mockedMethod = console[level] as unknown as {mock: {calls: {arguments: unknown[]}[]}};
  return mockedMethod.mock.calls.map((call) => call.arguments);
}

/** Minimal API Gateway HTTP API (payload 2.0) event. */
export function buildApiEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: '2.0',
    rawPath: '/v1/items',
    headers: {host: 'api.example.com', 'user-agent': 'unit-test'},
    requestContext: {http: {method: 'POST', path: '/v1/items'}},
    ...overrides,
  };
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
