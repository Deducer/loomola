import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getR2Client, r2BucketName } from "./client";

/** Reads a small text object (a stored playlist) through the server client. */
export async function getObjectText(key: string): Promise<string> {
  const res = await getR2Client().send(
    new GetObjectCommand({ Bucket: r2BucketName(), Key: key })
  );
  if (!res.Body) throw new Error(`empty body for ${key}`);
  return res.Body.transformToString("utf-8");
}
