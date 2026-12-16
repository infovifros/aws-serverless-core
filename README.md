# @vifros/aws-serverless-core

Core library for AWS Lambda services written in TypeScript: handler base classes, a structured logger,
a DynamoDB base model and compression helpers.

```bash
npm install @vifros/aws-serverless-core
```

Works on the Lambda `nodejs22.x`, `nodejs24.x` and `nodejs26.x` runtimes. The package is CommonJS and
has no ESM-only dependencies, so it loads with `require()` on Lambda.

For a complete service built on it, see [`serverless-blueprint`](https://github.com/infovifros/serverless-blueprint).

## HTTP handlers

`APIHandler` merges the JSON body, path parameters and query string of an API Gateway event into one
request object, validates it against a JSON Schema when you pass one, and turns the result or the error
into an API Gateway response.

```typescript
import {APIHandler, HandlerError, HandlerResponse} from '@vifros/aws-serverless-core';
import createItemSchema from './spec/schemaValidator.json';

interface CreateItemRequest {
  headers: Record<string, string | undefined>;
  name: string;
  price: number;
}

async function createItem(request: CreateItemRequest): Promise<HandlerResponse> {
  if (request.price > 1000) {
    // message, status code, capture stack trace, send SNS alert
    throw new HandlerError('Price too high', 422, false, false);
  }
  return new HandlerResponse({id: '123', name: request.name}, 201);
}

export const handler = new APIHandler(createItem, {schemaValidator: createItemSchema}).lambdaHandler;
```

- A `HandlerResponse` with a `null` body answers `204`.
- A request that fails schema validation answers `409` with the AJV errors.
- `request.headers` always carries `x-transaction-request-id` and `x-tracer-api-request-id` (generated
  when the caller does not send them), plus every other incoming header. A schema generated with
  "no extra properties" must therefore allow additional properties under `headers`.
- Responses are gzipped when the caller sends `Accept-Encoding: gzip`.
- An event carrying the header `X-KEEP-LAMBDA-WARN: BBBBBBBBBBBPPPP000` returns `200` at once without
  running the handler function (keep-warm ping).
- `APIAsyncHandler` is the same handler with `context.callbackWaitsForEmptyEventLoop = false`, for
  functions that keep database connections open between invocations.

Handlers are `async (event, context)`. Lambda `nodejs24.x` and later refuse handlers that declare a
`callback` parameter.

- A `HandlerError` can carry response headers: `new HandlerError('Busy', 429, false, false, {'Retry-After': '30'})`.
- Every error answered to the caller is logged: 5xx as an error with its stack, 4xx as a one-line warning.

### Configuration at the start of an invocation

Override `load(event, context)` to read secrets or feature flags before the request is parsed. It runs on every
invocation, so cache what it loads.

### Error alerts

When the environment variable `SNS_TOPIC_ARN_API_ERROR` is set, a `HandlerError` whose alert flag is
`true` (the default) is published to that SNS topic together with the triggering event. Credentials
and personal data are masked as in the logs, a `base64` body field is removed, and a body that is not JSON is not
sent. `SERVICE_NAME` is included as the
project name.

### Shared resources

```typescript
import {APIHandler, HandlerResponse, ResourceMap, Resources} from '@vifros/aws-serverless-core';

async function listItems(request: unknown, rawEvent: unknown, resources: ResourceMap): Promise<HandlerResponse> {
  const generateId = resources[Resources.UUIDV4] as () => string;
  return new HandlerResponse({requestId: generateId()});
}

export const handler = new APIHandler(listItems, {
  resourcesToLoad: [Resources.LOGGER, Resources.UUIDV4, Resources.STATUS_CODES],
}).lambdaHandler;
```

## SQS handlers

`EventSQSHandler` parses the JSON body of every record, adds its `messageId`, and passes the array to
your function. A record that is not valid JSON rejects the whole batch.

```typescript
import {EventSQSHandler, HandlerResponse} from '@vifros/aws-serverless-core';

async function processOrders(orders: {orderId: string; messageId: string}[]): Promise<HandlerResponse> {
  // ...
  return new HandlerResponse({processed: orders.length});
}

export const handler = new EventSQSHandler(processOrders).lambdaHandler;
```

## Logger

```typescript
import {Logger} from '@vifros/aws-serverless-core';

const logger = new Logger();
logger.info('[createItem] Creating item', {name: 'Keyboard', email: 'someone@example.com'});
logger.error('[createItem] Failed', error);
```

- Details are serialised as JSON, so nested objects and `Error` instances are logged in full.
- Credentials (`password`, `authorization`, `token`, `x-api-key`, `clientSecret`, `cookie`…), one-time codes, `email`
  and `phoneNumber` are masked at any depth, whatever the case or separators of the field name. Masking goes by field
  name: never write a secret inside the message text.
- Of an error, only its name, message, code, status, stack and cause are logged, not the request an HTTP client
  attaches to it.
- Details over 10,000 characters are truncated; circular references are logged as `[Circular]`.

## Security helpers

```typescript
import {maskSensitiveData, safeEqual} from '@vifros/aws-serverless-core';

maskSensitiveData({user: 'ana', password: 'x'}); // {user: 'ana', password: '***MASKED***'}; the logger does it for you
safeEqual(receivedSignature, expectedSignature); // constant-time comparison: use it for secrets, never ===
```

## DynamoDB base model

```typescript
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {DynamoDBBaseModel} from '@vifros/aws-serverless-core';

const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient(DynamoDBBaseModel.getConfigurations()));
const itemsModel = new DynamoDBBaseModel(documentClient, 'items-table');

await itemsModel.create({PK: 'ITEM#1', SK: 'META', name: 'Keyboard'});
await itemsModel.read({PK: 'ITEM#1', SK: 'META'}, {ProjectionExpression: 'name, price'});
await itemsModel.update({PK: 'ITEM#1', SK: 'META', price: 99});
await itemsModel.delete({PK: 'ITEM#1', SK: 'META'}); // soft delete: sets deletedAt
await itemsModel.delete({PK: 'ITEM#1', SK: 'META'}, true); // removes the item
```

- `create` and `update` stamp `createdAt` / `updatedAt`.
- `query` follows `LastEvaluatedKey` until every page is read, or until `Limit` items are collected.
- `batchGet` splits the keys into requests of 100 and retries unprocessed keys.
- `query` sends `ExpressionAttributeNames` only when there are names to send, so a key condition can be
  written with or without `#name` placeholders.
- `getConfigurations()` returns the options untouched when the SDK already has an endpoint
  (`AWS_ENDPOINT_URL` or `AWS_ENDPOINT_URL_DYNAMODB`, e.g. the AWS Emulator). Without one, and with
  `IS_OFFLINE=true`, it points at DynamoDB Local (`http://localhost:8000`).
  `@aws-sdk/client-dynamodb` is not a dependency of this package; install it in your service.

## Compression

`compressAndEncodeGzip(text)` and `compressAndEncodeBrotli(text)` return the compressed text as Base64.

## Development

```bash
nvm use            # Node 26
npm ci
npm run lint
npm test           # unit tests with a coverage gate
npm run build
```

Tests live next to the file they test: `src/libs/logger.class.ts` is tested by
`src/libs/logger.class.spec.ts`. There is no separate `test/` folder. Helpers shared by several tests are
in `src/testing/`. Neither the tests nor that folder are compiled into `dist/` or published.

## Releasing

Releases are automatic. Every merge to `develop` that changes the package publishes the next patch
version to npm, tags the commit and creates the GitHub Release.

To choose the version number (a minor or major release), open **Actions → Publish to npm → Run workflow**
and type it. Leave the box empty to get the next patch.

## License

MIT
