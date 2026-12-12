import type { Observations } from "../../../scripts/data/schema";
import { githubRepositoryOwner } from "../../data/plugin-icon-shared";

type Avatars = NonNullable<Observations["authorAvatars"]>;

/** Keep a previous verified image if the next observation or partial refresh omits it.
 * The observation already travels with the release; store only needed overrides. */
export function releaseAvatarOverrides(
  publishedUrls: string[], observed: Avatars = {}, previousObserved: Avatars = {},
  previousOverrides: Avatars = {}, collected: Avatars = {},
): Avatars {
  const result: Avatars = {};
  for (const owner of new Set(publishedUrls.map(url => githubRepositoryOwner(url)?.toLowerCase()).filter(Boolean))) {
    if (!owner) continue;
    let latest = observed[owner];
    for (const entry of [previousOverrides[owner], previousObserved[owner], collected[owner]]) {
      if (entry && (!latest || Date.parse(entry.checkedAt) > Date.parse(latest.checkedAt))) latest = entry;
    }
    if (latest && latest !== observed[owner]) result[owner] = latest;
  }
  return result;
}
