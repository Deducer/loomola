import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getR2Client, r2BucketName } from "./client";

const TIMEOUT_MS = 5_000;

/** Reads a small text object (a stored playlist) through the server client. */
export async function getObjectText(key: string): Promise<string> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced, because the signal stops the request but not a body already arriving.
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out reading ${key}`));
      abort.abort();
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(key, abort.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function read(key: string, signal: AbortSignal): Promise<string> {
  const { Body } = await getR2Client().send(
    new GetObjectCommand({ Bucket: r2BucketName(), Key: key }),
    { abortSignal: signal }
  );
  if (!Body) throw new Error(`empty body for ${key}`);
  signal.addEventListener("abort", () => {
    if ("destroy" in Body) Body.destroy();
  });
  return Body.transformToString("utf-8");
}
