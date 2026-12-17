import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectCampaignFormat,
  findUnsupportedSystemReason,
  readCampaignIdentity,
  schemaFingerprint,
  type SupersededCampaignFormat,
} from '../../../main/campaignArchiveDetect';
import { CampaignDatabase } from '../../../main/storage/campaignDatabase';

const temporaryDirectories: string[] = [];
const campaignId = '11111111-1111-4111-8111-111111111111';
const noEarlierRelease =
  'This campaign’s structure matches no earlier release that Salvage can ' +
  'convert.';
const alreadyCurrent =
  'This campaign’s structure is already current, so an outdated format is ' +
  'not what makes it unreadable.';

/**
 * A campaign database exactly as this release writes it.
 *
 * Built by the canonical creator rather than written out here, so "current"
 * can never quietly fall behind what the release actually writes.
 */
async function openCurrentCampaign(): Promise<DatabaseSync> {
  const directory = await mkdtemp(
    path.join(tmpdir(), 'blackbox-detect-test-'),
  );
  temporaryDirectories.push(directory);
  CampaignDatabase.create(directory, {
    createdAt: '2026-08-06T22:00:00.000Z',
    id: campaignId,
    name: 'Already Current',
    system: { id: 'dnd5e', settings: { defaultRulesVersion: '5.5e' } },
    updatedAt: '2026-08-06T22:00:00.000Z',
  }).close();
  return new DatabaseSync(path.join(directory, 'campaign.sqlite'));
}

/** Rewrites a current database into the shape the test formats froze. */
function writeSupersededShape(connection: DatabaseSync): void {
  connection.exec('DROP TABLE scene_token_snapshots');
}

/** A format recognized only by one exact schema, as a real one would be. */
function frozenFormat(
  version: number,
  fingerprint: string,
): SupersededCampaignFormat {
  return {
    convert: () => [],
    recognize: (connection) => schemaFingerprint(connection) === fingerprint,
    version,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe('detectCampaignFormat', () => {
  it('names the one format whose frozen schema matches exactly', async () => {
    const connection = await openCurrentCampaign();
    try {
      writeSupersededShape(connection);
      const format = frozenFormat(19, schemaFingerprint(connection));
      const other = frozenFormat(18, 'a schema no campaign here has');

      expect(detectCampaignFormat(connection, [other, format])).toEqual({
        format,
        ok: true,
      });
    } finally {
      connection.close();
    }
  });

  it('refuses a near match whose indexes differ despite identical columns', async () => {
    const connection = await openCurrentCampaign();
    try {
      writeSupersededShape(connection);
      const format = frozenFormat(19, schemaFingerprint(connection));
      connection.exec('DROP INDEX journal_page_assets_asset');

      expect(detectCampaignFormat(connection, [format])).toEqual({
        ok: false,
        reason: noEarlierRelease,
      });
    } finally {
      connection.close();
    }
  });

  it('refuses a campaign that more than one format claims rather than guessing', async () => {
    const connection = await openCurrentCampaign();
    try {
      writeSupersededShape(connection);
      const fingerprint = schemaFingerprint(connection);

      expect(
        detectCampaignFormat(connection, [
          frozenFormat(18, fingerprint),
          frozenFormat(19, fingerprint),
        ]),
      ).toEqual({
        ok: false,
        reason:
          'This campaign’s structure matches more than one earlier release, ' +
          'so Salvage cannot tell which one wrote it.',
      });
    } finally {
      connection.close();
    }
  });

  it('counts a recognizer that cannot read the database as no match', async () => {
    const connection = await openCurrentCampaign();
    try {
      const unreadable: SupersededCampaignFormat = {
        convert: () => [],
        recognize: (database) =>
          database.prepare('SELECT * FROM a_table_no_release_wrote').get() !==
            undefined,
        version: 19,
      };

      expect(detectCampaignFormat(connection, [unreadable])).toEqual({
        ok: false,
        reason: alreadyCurrent,
      });
    } finally {
      connection.close();
    }
  });

  it('refuses a campaign already carrying everything today’s schema added', async () => {
    const connection = await openCurrentCampaign();
    try {
      expect(detectCampaignFormat(connection, [])).toEqual({
        ok: false,
        reason: alreadyCurrent,
      });
    } finally {
      connection.close();
    }
  });

  it('refuses a shape no release ever wrote rather than guessing at one', async () => {
    const connection = await openCurrentCampaign();
    try {
      writeSupersededShape(connection);

      expect(detectCampaignFormat(connection, [])).toEqual({
        ok: false,
        reason: noEarlierRelease,
      });
    } finally {
      connection.close();
    }
  });
});

describe('findUnsupportedSystemReason', () => {
  it('accepts a system this release still bundles', async () => {
    const connection = await openCurrentCampaign();
    try {
      expect(findUnsupportedSystemReason(connection)).toBeNull();
    } finally {
      connection.close();
    }
  });

  it('names a system this release does not bundle', async () => {
    const connection = await openCurrentCampaign();
    try {
      connection
        .prepare(
          `UPDATE campaign_system SET system_id = 'pathfinder'
           WHERE singleton = 1`,
        )
        .run();

      expect(findUnsupportedSystemReason(connection)).toBe(
        'This campaign’s game system (“pathfinder”) is not one this ' +
          'version of BlackBox VTT can open.',
      );
    } finally {
      connection.close();
    }
  });
});

describe('readCampaignIdentity', () => {
  it('reads what the campaign calls itself without the canonical validators', async () => {
    const connection = await openCurrentCampaign();
    try {
      writeSupersededShape(connection);

      expect(readCampaignIdentity(connection)).toEqual({
        id: campaignId,
        name: 'Already Current',
      });
    } finally {
      connection.close();
    }
  });

  it('reports an unusable identity rather than carrying it forward', async () => {
    const connection = await openCurrentCampaign();
    try {
      /* Long enough for the table's own CHECK, but not a name the canonical
         campaign would ever hold. */
      connection
        .prepare(
          `UPDATE campaign_metadata SET name = '  Padded  ' WHERE singleton = 1`,
        )
        .run();

      expect(readCampaignIdentity(connection)).toBeNull();
    } finally {
      connection.close();
    }
  });
});
