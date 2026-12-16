import {createHash, timingSafeEqual} from 'node:crypto';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * Compares a received secret or signature with the expected one in constant time, so the response time does
 * not reveal how much of it matched. Both sides are hashed first because `timingSafeEqual` needs equal lengths.
 */
export function safeEqual(received: string, expected: string): boolean {
  return timingSafeEqual(digest(received), digest(expected));
}
