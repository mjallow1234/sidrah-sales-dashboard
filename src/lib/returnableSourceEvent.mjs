/** A source key is replay-safe only when the immutable payload hash is unchanged. */
export function payloadHashesMatch(storedHash, incomingHash) {
  return (storedHash ?? null) === (incomingHash ?? null);
}

/**
 * Historical/live ownership is defined by the approved reconciliation source
 * set. Event timestamps deliberately do not participate in this decision.
 */
export function isSourceInCutoverSet(sourceId, approvedSourceIds) {
  return approvedSourceIds instanceof Set && approvedSourceIds.has(String(sourceId));
}
