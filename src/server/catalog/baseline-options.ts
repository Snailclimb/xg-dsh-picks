import { catalogPool } from "./db";

export type BaselineOption = { id: string; name: string };

const baseline = `from catalog_release_state s
  join catalog_release r on r.id = s.active_release_id
  cross join lateral jsonb_array_elements(r.input_package->'editorial') e
  where e->>'publicationStatus' = 'published'`;

export async function baselineOptionPage(q: string, cursor: string, limit: number) {
  const { rows } = await (await catalogPool()).query<BaselineOption>(
    `select e->>'id' as id, e->>'name' as name ${baseline}
     and (e->>'id') collate "C" > $1
     and strpos(lower(concat(e->>'name', ' ', e->>'id')), lower($2)) > 0
     order by (e->>'id') collate "C" limit $3`, [cursor, q, limit + 1]);
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
}

export async function selectedBaselineOptions(ids: string[]) {
  if (!ids.length) return [];
  const { rows } = await (await catalogPool()).query<BaselineOption>(
    `select e->>'id' as id, e->>'name' as name ${baseline} and e->>'id' = any($1)`, [ids]);
  return rows;
}
