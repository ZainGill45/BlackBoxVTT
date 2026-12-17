import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { parseCampaignSystemState } from '../systems/catalog';

/**
 * Reading a campaign database that this release cannot open.
 *
 * Salvage starts where import does not: a local campaign directory carries no
 * export manifest, so nothing in it declares which release wrote it. The shape
 * of the database has to answer that instead, and it answers conservatively —
 * an exact match against a frozen historical schema, or no answer at all. A
 * near match is not a match: running a converter against a shape it was not
 * written for produces plausible-looking wreckage, which is worse for the
 * Game Master than being turned away.
 */

/**
 * A campaign format a published release wrote and this release has replaced.
 *
 * `recognize` matches a frozen copy of that release's shape exactly — for the
 * schema, through `schemaFingerprint` — and never consults today's runtime
 * validators, defaults, or constants, whose meaning moves on without it.
 * `convert` rewrites a staged copy straight into today's shape inside one
 * transaction the caller owns, and returns what it had to adjust; only its
 * result is held to today's validators.
 */
export interface SupersededCampaignFormat {
  convert(connection: DatabaseSync): string[];
  recognize(connection: DatabaseSync): boolean;
  version: number;
}

/**
 * Every superseded format this release can import or salvage.
 *
 * Only formats a published release shipped belong here. Format 20 is the first
 * supported format: the ones before it were written only by development
 * builds, so there is nothing yet to carry forward.
 */
export const SUPERSEDED_CAMPAIGN_FORMATS: readonly SupersededCampaignFormat[] =
  [];

export type CampaignFormatDetection =
  | { format: SupersededCampaignFormat; ok: true }
  | { ok: false; reason: string };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type TableColumns = Readonly<Record<string, readonly string[]>>;

/**
 * Exact fingerprint of a database's declared schema.
 *
 * Unlike a column inventory, it covers table constraints, STRICT declarations,
 * foreign keys, and explicit indexes as well as column names, so a frozen
 * historical schema can be recognized without accepting a near match.
 */
export function schemaFingerprint(connection: DatabaseSync): string {
  const rows = connection
    .prepare(
      `SELECT type, name, tbl_name, sql
       FROM sqlite_schema
       WHERE name NOT LIKE 'sqlite_%'
         AND type IN ('table', 'index', 'trigger')
         AND sql IS NOT NULL
       ORDER BY type, name`,
    )
    .all() as unknown as Array<{
    name: string;
    sql: string;
    tbl_name: string;
    type: string;
  }>;
  const canonical = rows.map(({ name, sql, tbl_name, type }) => [
    type,
    name,
    tbl_name,
    sql,
  ]);
  return createHash('sha256')
    .update(JSON.stringify(canonical))
    .digest('hex');
}

function readTableColumns(connection: DatabaseSync): TableColumns {
  const tables = connection
    .prepare(
      `SELECT name FROM sqlite_schema
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all() as unknown as Array<{ name: string }>;
  const schema: Record<string, string[]> = {};
  for (const { name } of tables) {
    schema[name] = (
      connection
        .prepare(`PRAGMA table_info('${name.replaceAll("'", "''")}')`)
        .all() as unknown as Array<{ name: string }>
    ).map((column) => column.name);
  }
  return schema;
}

/**
 * Whether the database already carries everything today's schema added.
 *
 * This only picks a clearer refusal message. It never selects a converter: a
 * campaign that reaches here is unreadable for some reason other than its age,
 * and saying so beats telling the Game Master their campaign is simply too old.
 */
function looksCurrent(schema: TableColumns): boolean {
  return (
    Object.hasOwn(schema, 'asset_permissions') &&
    (schema.assets?.includes('default_access') ?? false) &&
    (schema.journal_entries?.includes('permission_revision') ?? false) &&
    Object.hasOwn(schema, 'scene_permissions') &&
    Object.hasOwn(schema, 'scene_token_snapshots') &&
    (schema.scenes?.includes('default_access') ?? false)
  );
}

/**
 * Whether this database is exactly the given format's frozen shape.
 *
 * A recognizer that cannot even read the database has not recognized it:
 * reading arbitrary historical shapes is exactly where queries fail.
 */
export function recognizesCampaignFormat(
  format: SupersededCampaignFormat,
  connection: DatabaseSync,
): boolean {
  try {
    return format.recognize(connection);
  } catch {
    return false;
  }
}

/** Which superseded format wrote this database, or why none can be named. */
export function detectCampaignFormat(
  connection: DatabaseSync,
  formats: readonly SupersededCampaignFormat[],
): CampaignFormatDetection {
  const matches = formats.filter((format) =>
    recognizesCampaignFormat(format, connection));
  if (matches.length === 1) return { format: matches[0], ok: true };
  if (matches.length > 1) {
    return {
      ok: false,
      reason: 'This campaign’s structure matches more than one earlier ' +
        'release, so Salvage cannot tell which one wrote it.',
    };
  }
  return {
    ok: false,
    reason: looksCurrent(readTableColumns(connection))
      ? 'This campaign’s structure is already current, so an outdated ' +
        'format is not what makes it unreadable.'
      : 'This campaign’s structure matches no earlier release that Salvage ' +
        'can convert.',
  };
}

/** The reason this campaign's game system cannot be opened here, or null. */
export function findUnsupportedSystemReason(
  connection: DatabaseSync,
): string | null {
  const row = connection
    .prepare(
      `SELECT system_id, settings_json FROM campaign_system
       WHERE singleton = 1`,
    )
    .get() as { settings_json?: unknown; system_id?: unknown } | undefined;
  if (typeof row?.system_id !== 'string' || typeof row.settings_json !== 'string') {
    return 'This campaign does not record which game system it uses.';
  }
  let settings: unknown;
  try {
    settings = JSON.parse(row.settings_json);
  } catch {
    settings = null;
  }
  return parseCampaignSystemState({ id: row.system_id, settings })
    ? null
    : `This campaign’s game system (“${row.system_id}”) is not one this ` +
        'version of BlackBox VTT can open.';
}

/**
 * The campaign's own ID and name, read without the canonical validators.
 *
 * Salvage carries these forward so the converted database can be checked
 * against what the original claimed, the same way an import is checked against
 * its export manifest.
 */
export function readCampaignIdentity(
  connection: DatabaseSync,
): { id: string; name: string } | null {
  const row = connection
    .prepare(
      `SELECT campaign_id, name FROM campaign_metadata WHERE singleton = 1`,
    )
    .get() as { campaign_id?: unknown; name?: unknown } | undefined;
  if (
    typeof row?.campaign_id !== 'string' ||
    !UUID_PATTERN.test(row.campaign_id) ||
    typeof row.name !== 'string' ||
    row.name.normalize('NFKC').trim() !== row.name ||
    row.name.length < 1 ||
    row.name.length > 64
  ) {
    return null;
  }
  return { id: row.campaign_id, name: row.name };
}
