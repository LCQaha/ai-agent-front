import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export async function fileDigest(file) {
  const digest = sha256.create();
  const chunkSize = 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const chunk = file.slice(offset, offset + chunkSize);
    digest.update(new Uint8Array(await chunk.arrayBuffer()));
  }
  return bytesToHex(digest.digest());
}
