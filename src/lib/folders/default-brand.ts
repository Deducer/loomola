import { z } from "zod";
import { getBrandProfile } from "@/db/queries/brand-profiles";

export async function validFolderBrand(value: unknown, ownerId: string) {
  if (value === undefined || value === null) return true;
  const id = z.string().uuid().safeParse(value);
  return id.success && Boolean(await getBrandProfile(id.data, ownerId));
}
