import { createECDH } from "node:crypto";

/** Made for one run and thrown away. */
export function makePushKeys() {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  // The private key can be shorter by a leading zero.
  const secret = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32);
  return { VAPID_PUBLIC_KEY: pair.getPublicKey("base64url"), VAPID_PRIVATE_KEY: secret.toString("base64url"), VAPID_SUBJECT: "mailto:push@example.com" };
}
