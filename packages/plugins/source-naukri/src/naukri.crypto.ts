import { publicEncrypt, constants } from 'crypto';

/**
 * RSA public key used to sign the `Nkparam` header Naukri's own frontend JS
 * generates per request. Extracted via static analysis of Naukri's client
 * bundle (a public key, not a secret — anyone holding it can legitimately
 * generate tokens their backend accepts, since RSA-PKCS1v1.5 encryption is
 * a one-way operation from the public side). Verified against the real
 * jobapi/v3/search endpoint: 3/3 fresh tokens accepted with real job data,
 * no browser or session cookies involved.
 */
const NAUKRI_NKPARAM_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBALrlQ+djR0RjJwBF1xuisHmdFv334MIm
K6LgzJhmLhN7B5yuEyaKoasgXQk3+OQglsOaBxEJ0j5PcTL3nbOvt80CAwEAAQ==
-----END PUBLIC KEY-----`;

/**
 * Generates a fresh `Nkparam` token. Payload format (`v0|<timestamp>|121_<pageType>`)
 * and the "121" client-id segment are fixed values matched from the real
 * client bundle — Naukri's backend presumably decrypts this with the
 * corresponding private key and checks the timestamp is recent, which is
 * why a freshly-generated token works but a stale/reused one 406s.
 */
export function generateNkparam(pageType: 'srp' = 'srp'): string {
  const timestamp = Date.now();
  const plaintext = `v0|${timestamp}|121_${pageType}`;
  const encrypted = publicEncrypt(
    { key: NAUKRI_NKPARAM_PUBLIC_KEY, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(plaintext, 'utf8'),
  );
  return encrypted.toString('base64');
}
