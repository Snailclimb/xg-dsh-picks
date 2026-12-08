import { z } from "zod";
const cursor = z.strictObject({ at: z.iso.datetime(), id: z.string().min(1).max(400) });
export function updateCursor(value?: string) {
  if (!value) return undefined;
  try {
    if (value.length > 800) return undefined;
    return cursor.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch { return undefined; }
}
