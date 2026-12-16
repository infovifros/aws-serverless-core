const MASK = '***MASKED***';
const MAX_DEPTH = 10;

/** Keys (lowercase, without separators) whose value never reaches a log or an alert, whatever its type. */
const SECRET_KEYS = new Set([
  'password',
  'newpassword',
  'oldpassword',
  'currentpassword',
  'authorization',
  'proxyauthorization',
  'cookie',
  'cookies',
  'setcookie',
  'token',
  'idtoken',
  'accesstoken',
  'refreshtoken',
  'sessiontoken',
  'customtoken',
  'resettoken',
  'xusertoken',
  'xapikey',
  'apikey',
  'secret',
  'clientsecret',
  'secretkey',
  'secretaccesskey',
  'privatekey',
  'otp',
  // Repeats queryStringParameters as one string, where a single parameter cannot be masked.
  'rawquerystring',
]);

/** One-time codes are digits only; an error `code` such as `P2002` or `ECONNRESET` stays readable. */
const ONE_TIME_CODE = /^\d{4,8}$/;

/** Keeps enough of an address to recognise it: `jo*******os@example.com`. */
function maskEmail(email: string): string {
  if (!email) return email;
  const [localPart, domain] = email.split('@');
  if (localPart.length > 4) return `${localPart.slice(0, 2)}*******${localPart.slice(-2)}@${domain}`;
  if (localPart.length > 2) return `${localPart.slice(0, 1)}*******${localPart.slice(-1)}@${domain}`;
  return `***@${domain}`;
}

/** Keeps the last four digits: `****5678`. */
function maskPhoneNumber(phoneNumber: string): string {
  return phoneNumber.length > 4 ? `****${phoneNumber.slice(-4)}` : phoneNumber;
}

/** The masked value of a sensitive field, or `undefined` when the field is not sensitive. */
function maskField(key: string, value: unknown): {masked: unknown} | undefined {
  const normalisedKey = key.toLowerCase().replace(/[-_]/g, '');
  // An empty credential stays visible as empty, so a missing one can be diagnosed.
  if (SECRET_KEYS.has(normalisedKey)) return {masked: value ? MASK : value};
  if (typeof value !== 'string') return undefined;
  if (normalisedKey === 'email') return {masked: maskEmail(value)};
  if (normalisedKey === 'phonenumber') return {masked: maskPhoneNumber(value)};
  if (normalisedKey === 'code' && ONE_TIME_CODE.test(value)) return {masked: MASK};
  return undefined;
}

/**
 * The useful part of an error. HTTP client errors also carry the request they made, credentials included,
 * so nothing else is copied from them.
 */
function describeError(error: Error, path: object[]): Record<string, unknown> {
  const {code, statusCode, status, cause} = error as Error & Record<'code' | 'statusCode' | 'status' | 'cause', unknown>;
  return {
    name: error.name,
    message: error.message,
    ...(code !== undefined && {code}),
    ...((statusCode ?? status) !== undefined && {statusCode: statusCode ?? status}),
    stack: error.stack,
    ...(cause !== undefined && {cause: mask(cause, path)}),
  };
}

function mask(value: unknown, ancestors: object[]): unknown {
  if (value === null || typeof value !== 'object') return value;
  // Only ancestors count: the same object appearing twice side by side is not a cycle.
  if (ancestors.includes(value)) return '[Circular]';
  if (ancestors.length >= MAX_DEPTH) return '[Object]';

  const path = [...ancestors, value];
  if (value instanceof Error) return describeError(value, path);
  if (Array.isArray(value)) return value.map((item) => mask(item, path));
  if (ArrayBuffer.isView(value)) return `[${value.constructor.name}: ${value.byteLength} bytes]`;
  if (value instanceof Map || value instanceof Set) return `[${value.constructor.name}: ${value.size} entries]`;
  // Dates, decimals, database documents…: what JSON.stringify would write.
  if (typeof (value as {toJSON?: unknown}).toJSON === 'function') return mask((value as {toJSON: () => unknown}).toJSON(), path);

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const field = maskField(key, item);
      return [key, field ? field.masked : mask(item, path)];
    }),
  );
}

/**
 * Returns a copy of `value` that is safe to log or to send in an alert: credentials are replaced and
 * personal data is shortened, at any depth and whatever the case or separators of the key
 * (`x-api-key`, `apiKey`, `API_KEY`). The original is not modified.
 *
 * It works by field name: a secret written inside a message or any other text is not detected.
 */
export function maskSensitiveData(value: unknown): unknown {
  return mask(value, []);
}
