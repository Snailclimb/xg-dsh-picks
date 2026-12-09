import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { response, route } from "@/server/community/http";
import { readPublicFavoriteCursor, readPublicProfileFavoritesByPublicId } from "@/server/community/public-profile";
import { CommunityError } from "@/server/community/store";

export const GET = route(async (request: Request, context: { params: Promise<{ publicId: string }> }) => {
  const { publicId } = await context.params;
  let cursor;
  try {
    cursor = readPublicFavoriteCursor(new URL(request.url).searchParams.get("cursor"));
  } catch {
    throw new CommunityError(400, "INVALID_CURSOR");
  }
  const catalog = await readPublicCatalog();
  const page = await readPublicProfileFavoritesByPublicId(publicId, cursor, catalog);
  if (!page) throw new CommunityError(404, "NOT_FOUND");
  return response(page);
});
