/**
 * Narrows a decoded record to a non-null object whose members are named
 * fields rather than array positions.
 */
export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True only for strings that identify a finite JavaScript timestamp. */
export function isValidRecordTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** True only for strings containing at least one code unit. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** True only for finite integers at or above zero. */
export function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** True only for finite integers above zero. */
export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const SHA256_HEX = /^[a-f0-9]{64}$/u;

/** True only for a lowercase hex SHA-256 digest. */
export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value);
}

/**
 * True only for a non-empty, one-line record field whose bounded size keeps
 * diagnostics and durable identity tuples finite.
 */
export function isBoundedRecordString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\0\r\n]/u.test(value);
}

/** Identity shared by CLI responses, subprocess results, and output pages. */
export function isScipQueryProducer(value: unknown): value is { name: 'scip-query'; version: string } {
  return isRecordObject(value) && value['name'] === 'scip-query' && isNonEmptyString(value['version']);
}
