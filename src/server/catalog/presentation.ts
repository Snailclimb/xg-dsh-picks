import { githubRepositoryOwner } from "../../data/plugin-icon-shared";
import type { HomeDirectory } from "../../lib/home-directory";

type Presentation = Omit<HomeDirectory["presentation"], "authorCounts"> & {
  authorCounts?: Record<string, number>;
};

function selectKeys<T>(values: Record<string, T>, keys: Set<string>) {
  return Object.fromEntries(Array.from(keys).filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]]));
}

/** Include every card the client can display, including those in a rotation. */
export function selectPresentation(presentation: Presentation, displayed: readonly { id: string; repositoryUrl: string }[]) {
  const ids = new Set(displayed.map(plugin => plugin.id));
  const owners = new Set(displayed.map(plugin => githubRepositoryOwner(plugin.repositoryUrl)?.toLowerCase() ?? ""));
  return {
    registry: presentation.registry, authorCounts: selectKeys(presentation.authorCounts ?? {}, owners),
    avatars: selectKeys(presentation.avatars ?? {}, owners),
    icons: { iconByPlugin: selectKeys(presentation.icons.iconByPlugin, ids), authorLogos: selectKeys(presentation.icons.authorLogos, ids) },
  };
}
