import { createHash, createHmac } from "crypto";

import { getR2Config } from "@/lib/r2";

/**
 * Presigned PUT URLs for direct browser -> R2 uploads.
 *
 * Why hand-rolled rather than @aws-sdk/s3-request-presigner
 * --------------------------------------------------------
 * Adding the presigner package would pull a newer @aws-sdk major through
 * the lockfile and change the dependency graph of a repo that is about to
 * carry a live beta. SigV4 query-string signing is a fixed, well-specified
 * algorithm and R2 implements it exactly, so signing it here with node's
 * own crypto keeps this change to source files only — no package.json, no
 * package-lock.json, nothing for the Vercel build to resolve differently.
 *
 * Why direct-to-R2 at all
 * ----------------------
 * The previous path base64-encoded each JPEG into a JSON body posted to a
 * Vercel function. Base64 inflates bytes by ~37%, and Vercel serverless
 * functions reject request bodies over 4.5 MB, so a full-resolution phone
 * capture could not survive the trip. Signing a URL here and letting the
 * browser PUT the bytes straight to R2 removes Vercel from the data path
 * entirely: no size ceiling, no encoding, and the exact bytes produced by
 * the existing capture pipeline are what land in the bucket.
 *
 * The payload is signed as UNSIGNED-PAYLOAD because the browser streams
 * the blob and cannot cheaply hash it first. The URL is still scoped to a
 * single bucket, a single object key, the PUT method, and a short expiry,
 * so it cannot be used to write anywhere else.
 */

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

/**
 * AWS requires RFC 3986 encoding. encodeURIComponent leaves !'()* alone,
 * so those are escaped explicitly — a mismatch here produces a signature
 * that verifies locally and fails at R2.
 */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

/** Object keys are encoded per path segment — the separators stay literal. */
function encodeKeyPath(key: string): string {
  return key.split("/").map(encodeRfc3986).join("/");
}

/**
 * The one place capture object keys are constructed. Both the URL minter
 * and the metadata commit derive the key from (token, index) rather than
 * trusting a client-supplied string, so a browser cannot cause a row to
 * point at an object it did not upload.
 *
 * Format is unchanged from the previous server-side upload path:
 *   captures/<token>/<NN>.jpg
 */
export function captureObjectKey(token: string, index: number): string {
  return `captures/${token}/${String(index).padStart(2, "0")}.jpg`;
}

export type PresignedUpload = {
  url: string;
  key: string;
  expiresInSeconds: number;
};

export function presignR2Put({
  key,
  expiresInSeconds = 900,
}: {
  key: string;
  expiresInSeconds?: number;
}): PresignedUpload {
  const { accountId, accessKeyId, secretAccessKey, bucketName } = getR2Config();

  const host = `${accountId}.r2.cloudflarestorage.com`;
  const region = "auto";
  const service = "s3";

  // 20260801T134512Z / 20260801
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  // Path-style addressing: the account endpoint carries the bucket in the path.
  const canonicalUri = `/${encodeRfc3986(bucketName)}/${encodeKeyPath(key)}`;

  const queryParams: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresInSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ];

  const canonicalQuery = queryParams
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  // Only `host` is signed. Content-Type is deliberately left unsigned so the
  // browser is free to set it from the Blob without invalidating the
  // signature; R2 still records whatever Content-Type the PUT carries.
  const canonicalHeaders = `host:${host}\n`;

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");

  const signature = createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  return {
    url: `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    key,
    expiresInSeconds,
  };
}
