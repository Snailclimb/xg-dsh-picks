import { z } from "zod";
import { defaultCategories, resolveCategory } from "../../data/category-ids";
import { githubRepositoryOwner, resolveIconFor } from "../../data/plugin-icon-shared";
import type { DirectoryPlugin } from "../../data/catalog-types";
import { dateValue, rankingScore, sortMetric, type Sort } from "../../lib/filters";
import { directoryPlugin } from "../../lib/directory-card";
import { directoryPageSize } from "../../lib/directory";
import { freshnessSnapshot } from "../../lib/metrics";
import { AdminError } from "../admin/http";
import { directoryRatings } from "../community/rating-aggregate";
import { catalogPool } from "./db";
import { workbenchRepositoryMetrics, withRepositoryMetrics } from "./public-repository-metrics";
import { runtimeCatalogEnabled } from "./config";
import { readWorkbenchCatalog } from "./public-runtime";

export type CardFilter = { q: string; status: string; sort: Sort };
const token = z.tuple([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^[0-9a-f]{32}$/), z.string().min(1).max(120)]);
function decode(cursor: string) {
  try { return token.parse(JSON.parse(Buffer.from(cursor, "base64url").toString())); }
  catch { throw new AdminError(422, "INVALID_CURSOR"); }
}
type CardRow = { id: string; name: string; author: string; summary: string; short_description: string; category: string; category_label: string | null;
  tags: string[]; url: string; status: string; removal: boolean; featured: boolean; state: string | null };

// The release projection is immutable. Only its compact sort values are needed by PostgreSQL.
// Active draft fields and pending removals are resolved in the same statement as the cursor.
const pageSql = `
with recursive release as (
  select r.input_package, r.id, r.updated_at from catalog_release_state s join catalog_release r on r.id=s.active_release_id
), categories as (
  select * from jsonb_to_recordset(coalesce((select input_package->'categories' from release), $8::jsonb))
    as c(id text, label text, "redirectTo" text)
), category_mapping(id, canonical, label) as (
  select id, id, label from categories where "redirectTo" is null
  union all
  select c.id, m.canonical, m.label from categories c join category_mapping m on c."redirectTo" = m.id
), observation as (
  select id from catalog_observations order by captured_at desc,id desc limit 1
), baseline as (
  select e->>'id' id, e from release cross join lateral jsonb_array_elements(input_package->'editorial') e
), scores as (
  select * from jsonb_to_recordset($1::jsonb) as t(id text, name text, score float8)
), effective as (
  select p.id, coalesce(d.fields->>'name', pub.fields->>'name', e->>'name','') name,
    coalesce(d.fields->>'author', e->>'author','') author, coalesce(d.fields->>'summary', e->>'summary','') summary,
    coalesce(case when d.id is not null then d.fields->>'shortDescription' else e->>'shortDescription' end,'') short_description,
    coalesce(d.fields->'tags', e->'tags','[]') tags, coalesce(d.mapping->>'repositoryUrl',e#>>'{mapping,repositoryUrl}','') url,
    coalesce(d.fields->>'category',e->>'category',pub.fields->>'category','') raw_category,
    case when d.intent='unpublish' then 'unpublished' else coalesce(e->>'publicationStatus','draft') end status,
    coalesce(d.intent='unpublish',false) removal, coalesce(e->>'publicationStatus'='published' and e->>'featured' <> '',false) featured,
    d.state, d.version, d.updated_at
  from catalog_plugin p left join baseline b on b.id=p.id
  left join catalog_plugin_revision d on d.plugin_id=p.id and d.state in ('editing','ready','frozen')
  left join lateral (select fields from catalog_plugin_revision where plugin_id=p.id and state='published' order by created_at desc,id desc limit 1) pub on true
), resolved as (
  select effective.*, coalesce(m.canonical, raw_category) category, m.label category_label
  from effective left join category_mapping m on m.id = effective.raw_category
), matching as materialized (
  select r.*, coalesce(s.score,$5::float8) score,
    (select count(*) from unnest($4::text[]) t where strpos(lower(normalize(coalesce(s.name,r.name),NFKC)), t)>0) hits
  from resolved r left join scores s on s.id=r.id and (r.status='published' or r.removal)
  where ($3='all' or r.status=$3) and ($2='' or exists (select from unnest(array[r.id,r.name,r.author,r.summary,r.category]
    || array(select jsonb_array_elements_text(r.tags))) v where strpos(lower(v),lower($2))>0))
), ordered as materialized (
  select id, state, version, updated_at, row_number() over(order by hits desc,score desc,
    case when $10 then id end collate "und-x-icu", id collate "C") n from matching
), meta as (
  select count(*)::int total, md5(concat_ws('|',$7::text,md5($1::text),(select id||updated_at::text from release),
    (select id::text from observation),
    string_agg(concat_ws(':',id,state,version,updated_at),',' order by n))) version
  from ordered
), page_ids as materialized (
  select id, n from ordered
  where n > (case when $6::text is null then 0 else (select n from ordered where id=$6) end)
  order by n limit $9
), batch as (
  select m.*, p.n from page_ids p join matching m using(id)
)
select total,version,(select id from observation) observation,(select id || ':' || updated_at::text from release) as stamp,coalesce((select jsonb_agg(to_jsonb(batch) order by n) from batch),'[]') as items from meta`;

type PublicCatalog = Awaited<ReturnType<typeof readWorkbenchCatalog>>;
type Metrics = Awaited<ReturnType<typeof workbenchRepositoryMetrics>>["metrics"];

function buildRanks(catalog: PublicCatalog, metrics: Metrics, sort: Sort, at: number) {
  const display = new Map<string, DirectoryPlugin>();
  const scores = catalog.publicCommunityPluginIds.map(id => {
    const plugin = directoryPlugin(withRepositoryMetrics(catalog.publicPlugin(id)!, metrics));
    display.set(id, plugin);
    const score = sort === "recommended" ? rankingScore(plugin, at) : sort === "newest"
      ? dateValue(plugin.addedAt) : sortMetric(plugin, sort)?.value ?? -1;
    return { id, name: plugin.name, score };
  });
  return { display, scores: JSON.stringify(scores) };
}

// Bound memory even if staff open many old cursors. A purge or a metrics refresh
// replaces the source object, so the old projection cannot serve new reads.
const ranks: { catalog: PublicCatalog; metrics: Metrics; sort: Sort; clock: number; value: ReturnType<typeof buildRanks> }[] = [];
function publicRanks(catalog: PublicCatalog, metrics: Metrics, sort: Sort, at: number) {
  const clock = sort === "recommended" ? at : 0;
  const cached = ranks.find(entry => entry.catalog === catalog && entry.metrics === metrics && entry.sort === sort && entry.clock === clock);
  if (cached) return cached.value;
  const value = buildRanks(catalog, metrics, sort, at);
  ranks.unshift({ catalog, metrics, sort, clock, value });
  if (ranks.length > 4) ranks.pop();
  return value;
}

export async function pluginCardPage(filter: CardFilter, cursor: string | null) {
  const previous = cursor ? decode(cursor) : null;
  const at = previous?.[0] ?? freshnessSnapshot();
  const catalog = await readWorkbenchCatalog();
  const { metrics, observation } = await workbenchRepositoryMetrics(catalog);
  const { display, scores } = publicRanks(catalog, metrics, filter.sort, at);
  const terms = filter.sort === "recommended" ? filter.q.normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean) : [];
  const { rows: [result] } = await (await catalogPool()).query<{ total: number; version: string; stamp: string | null; observation: string | null; items: CardRow[] }>(pageSql,
    [scores, filter.q, filter.status, terms, ["stars","npm"].includes(filter.sort) ? -1 : 0,
      previous?.[2] ?? null, JSON.stringify([filter.q,filter.status,filter.sort,at,catalog.releaseRevision]), JSON.stringify(defaultCategories), directoryPageSize + 1, filter.sort === "recommended" || filter.sort === "newest"]);
  const expectedRelease = catalog.releaseId ? catalog.releaseId + ":" + catalog.releaseRevision : null;
  if (runtimeCatalogEnabled() && expectedRelease !== result.stamp) throw new AdminError(409, "CURSOR_STALE");
  if (observation !== undefined && result.observation !== observation) throw new AdminError(409, "CURSOR_STALE");
  if (previous && (previous[1] !== result.version || !result.items.length)) throw new AdminError(409, "CURSOR_STALE");
  const batch = result.items.slice(0,directoryPageSize);
  const ratings = await directoryRatings(batch.map(row => row.id)).catch(() => null);
  const items = batch.map(row => {
    const published = (row.status === "published" || row.removal) && display.get(row.id);
    const plugin: DirectoryPlugin = published || { id: row.id, name: row.name || row.id, author: row.author, summary: row.summary,
      shortDescription: row.short_description, category: row.category || "interface", repositoryUrl: row.url, tags: [row.tags[0] ?? "",row.tags[1] ?? ""],
      aliases: [], metrics: { github: null, npm: { downloads: null } } };
    const icon = resolveIconFor(plugin,catalog.presentation.icons);
    const owner = githubRepositoryOwner(plugin.repositoryUrl)?.toLowerCase();
    return { id: row.id, name: row.name || row.id, plugin, categoryLabel: published ? resolveCategory(catalog.registry,plugin.category)?.label : row.category_label ?? undefined,
      icon: icon.kind === "logo" ? { kind: "logo" as const, src: icon.logo.path } : icon, avatar: owner ? catalog.presentation.avatars?.[owner] : undefined,
      status: row.status, removal: row.removal, state: row.state, featured: row.featured, published: Boolean(published),
      rating: ratings ? ratings[row.id] ?? { average: null, count: 0 } : "unavailable" as const };
  });
  return { items, total: result.total, at, version: result.version, nextCursor: result.items.length > directoryPageSize
    ? Buffer.from(JSON.stringify([at,result.version,batch.at(-1)!.id])).toString("base64url") : null };
}

// Bound SSR work for directly opened return URLs. A release can switch between
// reads, in which case only pages from the new version may enter the cache.
export async function initialPluginCards(filter: CardFilter, requested: number) {
  for (let attempt = 0; ; attempt++) {
    try {
      const pages = [await pluginCardPage(filter, null)];
      const pageParams: (string | null)[] = [null];
      while (pages.length < Math.min(requested, 8)) {
        const cursor = pages.at(-1)!.nextCursor;
        if (!cursor) break;
        pages.push(await pluginCardPage(filter, cursor));
        pageParams.push(cursor);
      }
      return { pages, pageParams };
    } catch (error) {
      if (!(error instanceof AdminError && error.code === "CURSOR_STALE")) throw error;
      if (attempt) return { pages: [await pluginCardPage(filter, null)], pageParams: [null] };
    }
  }
}
