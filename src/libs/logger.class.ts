import {LogInterface, LogType} from '../interfaces/logger.interface';
import {maskSensitiveData} from './mask-sensitive-data';

// ─── Internal constants ───────────────────────────────────────────────────────

/**
 * Maximum byte size of a serialised log detail string before it is truncated.
 * Keeps individual log lines manageable in CloudWatch and avoids hitting the
 * 256 KB CloudWatch Logs event size limit.
 */
const MAX_LOG_DETAIL_BYTES = 10_000;

// ─── Logger ───────────────────────────────────────────────────────────────────

/** Writes to CloudWatch through `console`. Credentials and personal data are masked first. */
export class Logger implements LogInterface {
  // ── Public API ─────────────────────────────────────────────────────────────

  public debug(msg: string, ...supportingDetails: unknown[]): void {
    this.emitLogMessage(LogType.DEBUG, msg, supportingDetails);
  }

  public info(msg: string, ...supportingDetails: unknown[]): void {
    this.emitLogMessage(LogType.INFO, msg, supportingDetails);
  }

  public warn(msg: string, ...supportingDetails: unknown[]): void {
    this.emitLogMessage(LogType.WARN, msg, supportingDetails);
  }

  public error(msg: string, ...supportingDetails: unknown[]): void {
    this.emitLogMessage(LogType.ERROR, msg, supportingDetails);
  }

  // ── Core emission ──────────────────────────────────────────────────────────

  /**
   * Filters sensitive fields, serialises the detail payload to a bounded JSON
   * string, and emits the log line via the appropriate `console` method.
   *
   * Serialising to JSON ourselves (rather than passing objects directly to
   * `console`) ensures:
   * - Nested objects appear in full instead of being collapsed to `[Object]`.
   * - `Error` instances include `name`, `message`, and `stack`.
   * - Payloads that exceed `MAX_LOG_DETAIL_BYTES` are truncated with a clear
   *   notice so CloudWatch lines stay within the 256 KB event limit.
   */
  private emitLogMessage(msgType: LogType, msg: string, supportingDetails: unknown[]): void {
    const logPrefix = `${msgType.toUpperCase()} ${msg}`;

    if (supportingDetails.length === 0) {
      // eslint-disable-next-line no-console
      console[msgType](logPrefix);
      return;
    }

    const maskedDetails = supportingDetails.map((detail) => maskSensitiveData(detail));
    const serialisedDetail = this.serialiseLogDetail(maskedDetails);

    // eslint-disable-next-line no-console
    console[msgType](logPrefix, serialisedDetail);
  }

  // ── Serialisation ──────────────────────────────────────────────────────────

  /**
   * Serialises the masked detail array to a JSON string.
   *
   * - When the array has a single element, the element itself (not wrapped in
   *   an array) is serialised for cleaner output.
   * - If the JSON representation exceeds `MAX_LOG_DETAIL_BYTES`, the string is
   *   truncated and a suffix records the number of omitted bytes.
   * - Circular references and non-serialisable values are caught and replaced
   *   with a fallback message.
   */
  private serialiseLogDetail(maskedDetails: unknown[]): string {
    const payload = maskedDetails.length === 1 ? maskedDetails[0] : maskedDetails;

    try {
      const fullJson = JSON.stringify(payload);

      if (fullJson === undefined) return 'undefined';

      if (fullJson.length <= MAX_LOG_DETAIL_BYTES) {
        return fullJson;
      }

      const omittedBytes = fullJson.length - MAX_LOG_DETAIL_BYTES;
      return (
        fullJson.substring(0, MAX_LOG_DETAIL_BYTES) +
        ` … [truncated — ${omittedBytes} additional bytes omitted, adjust MAX_LOG_DETAIL_BYTES to see more]`
      );
    } catch {
      return '[Logger: unable to serialise log detail — possible circular reference]';
    }
  }
}
