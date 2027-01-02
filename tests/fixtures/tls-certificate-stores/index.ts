// tls.getCACertificates("system") has the certificates of the files that OpenSSL reads, each once.
import { fileURLToPath } from "node:url";

const at = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const NONE = at("missing");
const read = `
  import { getCACertificates } from "node:tls";
  import { X509Certificate } from "node:crypto";
  const certificates = getCACertificates("system");
  console.log(certificates.map(pem => new X509Certificate(pem).subject.split("\\n").at(-2)), certificates === getCACertificates("system"), Object.isFrozen(certificates));`;
const stores = {
  file: { SSL_CERT_FILE: at("bundle.pem"), SSL_CERT_DIR: NONE },
  folder: { SSL_CERT_FILE: NONE, SSL_CERT_DIR: at("folder") },
  "both, with two folders": { SSL_CERT_FILE: at("bundle.pem"), SSL_CERT_DIR: `${NONE}:${at("folder")}` },
  none: { SSL_CERT_FILE: "", SSL_CERT_DIR: "" },
};
for (const [name, env] of Object.entries(stores)) {
  const { stdout, stderr } = Bun.spawnSync([process.execPath, "-e", read], { env: { ...process.env, ...env } });
  console.log(`${name}:`, `${stdout}${stderr}`.trim());
}
