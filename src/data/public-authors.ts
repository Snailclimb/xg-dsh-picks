import { publicPlugins } from "./public-catalog";
import { githubRepositoryOwner } from "./plugin-icons";
import { indexAuthors } from "../lib/authors";

// Both file releases and database releases publish this same frozen catalog.
const authors = indexAuthors(publicPlugins);
export const publicAuthor = (account: string) => authors.get(account.toLowerCase());
export function publicAuthorPluginCount(repositoryUrl: string) {
  const owner = githubRepositoryOwner(repositoryUrl);
  return owner ? publicAuthor(owner)?.plugins.length ?? 0 : 0;
}
