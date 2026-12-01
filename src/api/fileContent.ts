// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { ApiError, get, getBlob } from "./graph";

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  // In pieces, the arguments of one call are limited
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// A file attachment with its contentBytes. A backend may refuse them for a
// large file (400) and hand out the bytes as $value only: the answer is then
// put together from the properties in select and that.
export async function getFileContent<T extends { contentBytes?: string | null }>(path: string, select: string[]): Promise<T> {
  try {
    return await get<T>(path);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 400) throw err;
    try {
      const [properties, content] = await Promise.all([get<T>(path, { select }), getBlob(`${path}/$value`)]);
      return { ...properties, contentBytes: await toBase64(content) };
    } catch {
      // What was refused first says more
      throw err;
    }
  }
}
