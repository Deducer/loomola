/**
 * Client-facing recordings (`media_objects.client_facing`): a visitor gets the
 * title and the player, nothing else. The share page and the public routes that
 * serve the transcript or comments all ask this one function, so what the page
 * leaves out can't be fetched beside it. The owner always sees everything.
 */
export function isCleanFor(
  rec: { clientFacing: boolean; ownerId: string },
  viewer: { id: string } | null
): boolean {
  return rec.clientFacing && viewer?.id !== rec.ownerId;
}

/** `{ clientFacing: boolean }` from a request body; anything else is null. */
export function parseClientFacing(body: unknown): boolean | null {
  const value = (body as { clientFacing?: unknown } | null)?.clientFacing;
  return typeof value === "boolean" ? value : null;
}
