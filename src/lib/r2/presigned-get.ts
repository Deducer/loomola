import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getPresignClient, r2BucketName } from "./client";

const DEFAULT_EXPIRES_SEC = 3600;
/** SigV4 refuses a presigned URL valid for more than 7 days. */
const MAX_EXPIRES_SEC = 7 * 24 * 3600;

/**
 * Returns a signed GET URL valid for 1 hour, or `opts.expiresIn` seconds
 * (clamped to 1 s .. 7 days, the presign maximum). When `opts.filename` is
 * supplied, the signed URL includes a `Content-Disposition: attachment`
 * directive with the given filename — clicking it triggers a browser
 * download instead of inline playback.
 */
export async function presignGet(
  key: string,
  opts: { filename?: string; expiresIn?: number } = {}
): Promise<string> {
  const client = getPresignClient();
  const command = new GetObjectCommand({
    Bucket: r2BucketName(),
    Key: key,
    ResponseContentDisposition: opts.filename
      ? `attachment; filename="${opts.filename.replace(/"/g, "")}"`
      : undefined,
  });
  const requested = opts.expiresIn ?? DEFAULT_EXPIRES_SEC;
  const expiresIn = Number.isFinite(requested)
    ? Math.min(Math.max(Math.floor(requested), 1), MAX_EXPIRES_SEC)
    : DEFAULT_EXPIRES_SEC;
  return getSignedUrl(client, command, { expiresIn });
}
