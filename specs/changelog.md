# Changelog

All notable changes to `@vifros/aws-serverless-core` will be documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html)

---

## [1.1.3]

### Added
- `README.md`, shown on the npm page.

### Changed
- Releases are automatic: every merge to `develop` that changes the package publishes the next patch
  version, tags the commit and creates the GitHub Release. A specific version can be typed when running
  the workflow by hand. Publishing authenticates with npm Trusted Publishing; the `NPM_TOKEN` secret is
  no longer used.

## [1.1.2] — 2026-12-14

### Added
- Unit tests (`npm test`, Node's built-in test runner, no extra dependencies) for the handlers, the
  logger, the DynamoDB model and the compression helpers. CI and the publish workflow run them, with a
  coverage gate of 90% lines / 90% functions / 80% branches.

### Fixed
- `Logger` no longer overflows the stack when a logged object contains a circular reference; the
  repeated object is logged as `[Circular]`.

### Changed
- Request and trace IDs come from `node:crypto` `randomUUID()`; the `uuid` dependency is gone. `uuid` 13 is
  ESM-only and the Lambda Node.js runtime refused to `require()` it from this CommonJS build, so every
  handler built on this library failed to load once deployed (`ERR_REQUIRE_ESM`).
- Built, linted and published with Node.js 26 (`.node-version`). `engines.node` stays `>=22`, so services
  that have not moved to `nodejs26.x` yet can still install it.
- Publishing is triggered by pushing a version tag on a commit that is in `develop` (see
  `.github/workflows/publish.yml`); a GitHub Release is no longer required.
- Dependencies updated within their ranges; `npm audit` reports 0 vulnerabilities.

## [1.0.0] — 2026-04-08

### Added
- Initial release extracted from `api-reader/core/`
- `HandlerResponse` — Lambda response wrapper
- `HandlerError` — Custom error with statusCode, alertFlag, and optional stack trace
- `BaseHandler` — Core Lambda handler with SNS error alerting and gzip support
- `APIHandler` — HTTP API handler with body/query/path parsing, header extraction, AJV schema validation
- `EventSQSHandler` — SQS event handler with record parsing and schema validation
- `APIAsyncHandler` — Async Lambda handler with `callbackWaitsForEmptyEventLoop = false`
- `DynamoDBBaseModel` — DynamoDB abstraction with create, read, update, delete (soft/force), query (paginated), batchGet (auto-chunked with retry)
- `Logger` — Structured logger with automatic masking of `password`, `email`, and `phoneNumber` fields
- `compressAndEncodeGzip` / `compressAndEncodeBrotli` — Compression utilities
- Full TypeScript interfaces: `BaseDynamoDbModel`, `GSI1–5Key`, `DynamoDBQuery`, `LambdaResponse`, `LogInterface`, `Request`, etc.
- npm workspace setup at VERBOS root — `api-reader` consumes `@vifros/aws-serverless-core` via workspace symlink
