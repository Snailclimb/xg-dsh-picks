import { route } from "@/server/community/http";
import { publicDirectoryRatings } from "@/server/community/rating-aggregate";

export const GET = route(async () => Response.json(await publicDirectoryRatings(), {
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
}));
