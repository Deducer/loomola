import { getOptionalAuthUser } from "@/lib/require-auth";
import { isUnlockedForStack } from "@/lib/viewer/stack-unlock";

/**
 * May this request see the recording's media? Anyone may when there is no
 * password. Otherwise the owner's session, or an unlock cookie for this slug or
 * any sibling version with the same password (see isUnlockedForStack), is
 * needed. Shared by refresh-url and the HLS playlists so they can't drift.
 */
export async function canViewRecording(
  request: Request,
  slug: string,
  rec: { id: string; ownerId: string; versionGroupId: string | null; passwordHash: string | null }
): Promise<boolean> {
  if (!rec.passwordHash) return true;
  const user = await getOptionalAuthUser(request);
  if (!!user && user.id === rec.ownerId) return true;
  return isUnlockedForStack(slug, rec);
}
