import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  create as createTar,
  extract as extractTar,
  list as listTar,
  WriteEntry,
} from 'tar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetRepository } from '../../../main/assetRepository';
import {
  schemaFingerprint,
  type SupersededCampaignFormat,
} from '../../../main/campaignArchiveDetect';
import { CampaignArchiveService } from '../../../main/campaignArchiveService';
import { CampaignRepository } from '../../../main/campaignRepository';
import { JournalRepository } from '../../../main/journalRepository';
import type { SceneRepository } from '../../../main/sceneRepository';
import { CampaignDatabase } from '../../../main/storage/campaignDatabase';
import { createTokenSnapshotSchema } from '../../../main/storage/tokenSnapshotSchema';
import { createDefaultDnd5eCharacterData } from '../../../systems/dnd5e/characterData';
import {
  DND5E_CHARACTER_ENTRY_TYPE_ID,
  DND5E_SPELL_ENTRY_TYPE_ID,
} from '../../../systems/dnd5e/definition';
import {
  createDefaultDnd5eSpellData,
  createDefaultDnd5eSpellRollStep,
} from '../../../systems/dnd5e/spellData';

const sourceId = '11111111-1111-4111-8111-111111111111';
const importedId = '22222222-2222-4222-8222-222222222222';
const actorId = '33333333-3333-4333-8333-333333333333';
const unreadableId = '55555555-5555-4555-8555-555555555555';
const now = new Date('2026-08-06T22:00:00.000Z');
const importedIdentityWarning =
  'Server identity was not imported; a new TLS identity will be generated.';
const salvagedIdentityWarning =
  'Server identity was not carried over; a new TLS identity will be ' +
  'generated, and players will be asked to trust this campaign again.';
const supersededVersion = 19;
const restoredSnapshotsWarning =
  'Restored the token snapshot table that test format 19 lacked.';
const temporaryDirectories: string[] = [];

/** Rewrites a current campaign database into the test format's shape. */
function writeSupersededShape(connection: DatabaseSync): void {
  connection.exec('DROP TABLE scene_token_snapshots');
}

/**
 * Stands in for a release this one superseded, since no published release
 * has been superseded yet. Its campaigns are today's schema without the token
 * snapshot table, which today's open refuses, and it is recognized by that
 * schema's exact fingerprint, as a real release's frozen shape would be.
 */
async function supersededTestFormat(
  campaignDirectory: string,
  scratchDirectory: string,
): Promise<SupersededCampaignFormat> {
  const source = new DatabaseSync(
    path.join(campaignDirectory, 'campaign.sqlite'),
    { readOnly: true },
  );
  const copyPath = path.join(scratchDirectory, 'superseded-shape.sqlite');
  try {
    await backup(source, copyPath);
  } finally {
    source.close();
  }
  const copy = new DatabaseSync(copyPath);
  let fingerprint: string;
  try {
    writeSupersededShape(copy);
    fingerprint = schemaFingerprint(copy);
  } finally {
    copy.close();
  }
  return {
    convert: (connection) => {
      createTokenSnapshotSchema(connection);
      return [restoredSnapshotsWarning];
    },
    recognize: (connection) => schemaFingerprint(connection) === fingerprint,
    version: supersededVersion,
  };
}

/**
 * Lays down a campaign directory that the test format wrote and this release
 * cannot open. Like any campaign on disk, it carries no export manifest, so
 * nothing in it declares the format its data was written in.
 */
async function layUnreadableCampaign(
  campaignDirectory: string,
  rootDirectory: string,
  name = 'Lost Meridian',
): Promise<string> {
  const directory = path.join(rootDirectory, unreadableId);
  await cp(campaignDirectory, directory, { recursive: true });
  const connection = new DatabaseSync(path.join(directory, 'campaign.sqlite'));
  try {
    connection
      .prepare('UPDATE campaign_metadata SET name = ? WHERE singleton = 1')
      .run(name);
    writeSupersededShape(connection);
  } finally {
    connection.close();
  }
  return directory;
}

/**
 * Unpacks an exported archive, lets the test change it, and packs it again,
 * followed by any extra entries made in memory.
 */
async function repackArchive(
  archivePath: string,
  temporaryDirectory: string,
  label: string,
  change: (directory: string) => Promise<void> | void,
  extraEntries: readonly WriteEntry[] = [],
): Promise<string> {
  const directory = path.join(temporaryDirectory, label);
  await mkdir(directory);
  await extractTar({
    cwd: directory,
    file: archivePath,
    strict: true,
  });
  await change(directory);
  const repackedPath = path.join(
    temporaryDirectory,
    `${label}.blackbox-campaign`,
  );
  await createTar(
    {
      cwd: directory,
      file: repackedPath,
      gzip: true,
      portable: true,
      strict: true,
    },
    ['export.json', 'campaign.sqlite', 'content/assets', ...extraEntries],
  );
  return repackedPath;
}

async function listedEntries(archivePath: string): Promise<string[]> {
  const entries: string[] = [];
  await listTar({
    file: archivePath,
    onEntry: (entry) => {
      entries.push(`${entry.type} ${entry.path}`);
    },
  });
  return entries;
}

async function declareFormat(
  directory: string,
  formatVersion: number,
): Promise<void> {
  const manifestPath = path.join(directory, 'export.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    formatVersion: number;
  };
  manifest.formatVersion = formatVersion;
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
}

async function fixture(
  { supersededFormat = false }: { supersededFormat?: boolean } = {},
) {
  const temporaryDirectory = await mkdtemp(
    path.join(tmpdir(), 'blackbox-campaign-archive-test-'),
  );
  temporaryDirectories.push(temporaryDirectory);
  const rootDirectory = path.join(temporaryDirectory, 'campaigns');
  const trashItem = vi.fn(async () => undefined);
  const campaigns = new CampaignRepository({
    createId: () => sourceId,
    now: () => new Date('2026-08-01T12:00:00.000Z'),
    rootDirectory,
    trashItem,
  });
  const created = await campaigns.create({ name: 'Iron Meridian' });
  if (!created.ok) throw new Error(created.error.message);
  const campaignDirectory = path.join(rootDirectory, sourceId);
  const database = CampaignDatabase.open(campaignDirectory);
  const assets = new AssetRepository({
    database,
    trashItem: (targetPath) => rm(targetPath, { force: true, recursive: true }),
  });
  const sourceAsset = path.join(temporaryDirectory, 'map.png');
  await writeFile(
    sourceAsset,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
  );
  const importedAsset = await assets.importFiles([sourceAsset], {
    id: actorId,
    role: 'gm',
  });
  if (!importedAsset.ok || !importedAsset.value[0]) {
    throw new Error('Asset fixture could not be created.');
  }
  const asset = importedAsset.value[0];
  const journalIds = [
    '44444444-4444-4444-8444-444444444444',
    '66666666-6666-4666-8666-666666666666',
  ];
  const journal = new JournalRepository({
    assets,
    createId: () => journalIds.shift()!,
    database,
    now: () => new Date('2026-08-01T12:00:00.000Z'),
    scenes: {
      findDependents: vi.fn(async () => ({ ok: true as const, value: [] })),
    } as unknown as SceneRepository,
    touchCampaign: vi.fn(async () => undefined),
  });
  const createdCharacter = await journal.createEntry(
    { kind: 'gm' },
    DND5E_CHARACTER_ENTRY_TYPE_ID,
  );
  if (!createdCharacter.ok || createdCharacter.value.kind !== 'system') {
    throw new Error('Character fixture could not be created.');
  }
  const characterData = createDefaultDnd5eCharacterData();
  characterData.features = [{
    description: 'A current archive feature.',
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Archive Feature',
    source: 'Fixture',
    sourceType: 'Test',
    type: 'feature',
  }];
  const updatedCharacter = await journal.updateEntryData({ kind: 'gm' }, {
    data: characterData,
    entryId: createdCharacter.value.id,
    expectedRevision: createdCharacter.value.revision,
  });
  if (!updatedCharacter.ok) throw new Error('Character fixture could not be updated.');
  const createdSpell = await journal.createEntry(
    { kind: 'gm' },
    DND5E_SPELL_ENTRY_TYPE_ID,
  );
  if (!createdSpell.ok || createdSpell.value.kind !== 'system') {
    throw new Error('Spell fixture could not be created.');
  }
  const spellData = createDefaultDnd5eSpellData();
  spellData.classes = ['Sorcerer', 'Wizard'];
  spellData.description = 'A representative authored archive Spell.';
  spellData.level = 3;
  spellData.school = 'Evocation';
  const damage = createDefaultDnd5eSpellRollStep(
    'damage',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
  );
  if (damage.purpose !== 'damage') throw new Error('Damage fixture is invalid.');
  damage.damageType = 'fire';
  damage.terms = [
    {
      count: 8,
      kind: 'dice',
      scaling: 'cast-level',
      sides: 6,
      tiers: [
        { count: 8, minimum: 3 },
        { count: 9, minimum: 4 },
      ],
    },
    {
      kind: 'flat',
      scaling: 'cast-level',
      tiers: [
        { minimum: 3, value: 3 },
        { minimum: 4, value: 4 },
      ],
      value: 3,
    },
  ];
  spellData.rollSteps = [damage];
  const updatedSpell = await journal.updateEntryData({ kind: 'gm' }, {
    data: spellData,
    entryId: createdSpell.value.id,
    expectedRevision: createdSpell.value.revision,
  });
  if (!updatedSpell.ok) throw new Error('Spell fixture could not be updated.');
  database.close();
  const networkDirectory = path.join(campaignDirectory, 'content', 'network');
  await mkdir(networkDirectory, { recursive: true });
  await writeFile(path.join(networkDirectory, 'campaign-key.pem'), 'private');

  const archiveWithoutExtension = path.join(temporaryDirectory, 'Iron Meridian');
  const archivePath = `${archiveWithoutExtension}.blackbox-campaign`;
  const dialogs = {
    chooseExportPath: vi.fn(
      async (): Promise<string | null> => archiveWithoutExtension,
    ),
    chooseImportPath: vi.fn(async (): Promise<string | null> => archivePath),
  };
  /* Without the test format the service runs with the real list, which no
     published release has added to yet. */
  const supersededFormats = supersededFormat
    ? [await supersededTestFormat(campaignDirectory, temporaryDirectory)]
    : undefined;
  const service = new CampaignArchiveService({
    campaigns,
    createId: () => importedId,
    dialogs,
    now: () => now,
    rootDirectory,
    sourceRelease: '1.0.0-dev',
    supersededFormats,
    warn: vi.fn(),
  });
  return {
    archivePath,
    asset,
    campaignDirectory,
    campaigns,
    dialogs,
    rootDirectory,
    service,
    temporaryDirectory,
    trashItem,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe('CampaignArchiveService', () => {
  it('exports and reconstructs a fresh canonical campaign with its assets', async () => {
    const {
      archivePath,
      asset,
      campaignDirectory,
      campaigns,
      dialogs,
      rootDirectory,
      service,
      temporaryDirectory,
    } = await fixture();

    await expect(service.exportCampaign({ id: sourceId })).resolves.toEqual({
      ok: true,
      value: { fileName: 'Iron Meridian.blackbox-campaign' },
    });
    await expect(access(archivePath)).resolves.toBeUndefined();
    expect(dialogs.chooseExportPath).toHaveBeenCalledWith(
      'Iron Meridian.blackbox-campaign',
    );
    const inspectionDirectory = path.join(temporaryDirectory, 'archive-inspection');
    await mkdir(inspectionDirectory);
    await extractTar({
      cwd: inspectionDirectory,
      file: archivePath,
      strict: true,
    });
    expect(JSON.parse(await readFile(
      path.join(inspectionDirectory, 'export.json'),
      'utf8',
    ))).toMatchObject({ formatVersion: 20 });

    const imported = await service.importCampaign();
    expect(imported).toEqual({
      ok: true,
      value: {
        campaign: {
          createdAt: '2026-08-01T12:00:00.000Z',
          id: importedId,
          name: 'Iron Meridian (Imported)',
          system: {
            id: 'dnd5e',
            settings: { defaultRulesVersion: '5.5e' },
          },
          updatedAt: now.toISOString(),
        },
        report: {
          sourceRelease: '1.0.0-dev',
          warnings: [
            'Server identity was not imported; a new TLS identity will be generated.',
          ],
        },
      },
    });

    const importedDirectory = path.join(rootDirectory, importedId);
    const importedDatabase = CampaignDatabase.open(importedDirectory);
    const importedAssets = new AssetRepository({
      database: importedDatabase,
      trashItem: vi.fn(),
    });
    await expect(importedAssets.readManifest()).resolves.toMatchObject({
      assets: [
        {
          id: asset.id,
          sha256: asset.sha256,
          sizeBytes: asset.sizeBytes,
        },
      ],
    });
    const characterRow = importedDatabase.connection.prepare(
      `SELECT data_json FROM journal_entries
       WHERE type_id = 'dnd5e.character' AND name = 'New Character'`,
    ).get() as { data_json: string } | undefined;
    expect(JSON.parse(characterRow!.data_json)).toMatchObject({
      features: [{
        description: 'A current archive feature.',
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        name: 'Archive Feature',
        source: 'Fixture',
        sourceType: 'Test',
        type: 'feature',
      }],
    });
    const spellRow = importedDatabase.connection.prepare(
      `SELECT data_json, default_access FROM journal_entries
       WHERE type_id = 'dnd5e.spell' AND name = 'New Spell'`,
    ).get() as { data_json: string; default_access: string } | undefined;
    expect(spellRow?.default_access).toBe('view');
    expect(JSON.parse(spellRow!.data_json)).toMatchObject({
      classes: ['Sorcerer', 'Wizard'],
      level: 3,
      rollSteps: [{
        damageType: 'fire',
        purpose: 'damage',
        terms: expect.arrayContaining([{
          kind: 'flat',
          scaling: 'cast-level',
          tiers: [
            { minimum: 3, value: 3 },
            { minimum: 4, value: 4 },
          ],
          value: 3,
        }]),
      }],
      school: 'Evocation',
    });
    importedDatabase.close();
    await expect(
      access(
        path.join(
          importedDirectory,
          'content',
          'assets',
          `${asset.id}.${asset.extension}`,
        ),
      ),
    ).resolves.toBeUndefined();
    await expect(
      access(path.join(importedDirectory, 'content', 'network')),
    ).rejects.toMatchObject({ code: 'ENOENT' });

    const sourceDatabase = CampaignDatabase.open(campaignDirectory);
    expect(sourceDatabase.readManifest().id).toBe(sourceId);
    sourceDatabase.close();
    const listed = await campaigns.list();
    expect(
      listed.ok ? listed.value.map((campaign) => campaign.name) : [],
    ).toEqual(['Iron Meridian (Imported)', 'Iron Meridian']);
  });

  it('rejects malformed archives without installing a campaign', async () => {
    const { archivePath, campaigns, service } = await fixture();
    await writeFile(archivePath, 'not an archive');

    await expect(service.importCampaign()).resolves.toEqual({
      error: {
        code: 'invalid_archive',
        message: 'The selected campaign archive is invalid or incomplete.',
      },
      ok: false,
    });
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value.map((campaign) => campaign.id) : []).toEqual([
      sourceId,
    ]);
  });

  /* Import unpacks a file the Game Master picked, so its bytes are untrusted:
     only the campaign layout's own files and folders may come out of it. */
  it.each([
    {
      entry: () =>
        new WriteEntry({
          linkpath: '../../outside.txt',
          path: 'content/assets/escape',
          type: 'SymbolicLink',
        }),
      label: 'a symbolic link',
      packed: 'SymbolicLink content/assets/escape',
    },
    {
      entry: () =>
        new WriteEntry({
          linkpath: 'campaign.sqlite',
          path: 'content/assets/linked',
          type: 'Link',
        }),
      label: 'a hard link',
      packed: 'Link content/assets/linked',
    },
    {
      entry: () => new WriteEntry({ path: '../outside.txt' }, 'escaped'),
      label: 'a path that climbs out of the archive',
      packed: 'File ../outside.txt',
    },
    {
      entry: () => new WriteEntry({ path: 'notes.txt' }, 'stray'),
      label: 'a file outside the campaign layout',
      packed: 'File notes.txt',
    },
    {
      entry: () => new WriteEntry({ path: 'export.json' }, '{}'),
      label: 'a second export manifest',
      packed: 'File export.json',
    },
  ])('refuses an archive holding $label', async ({ entry, packed }) => {
    const { archivePath, campaigns, dialogs, service, temporaryDirectory } =
      await fixture();
    await service.exportCampaign({ id: sourceId });
    const hostilePath = await repackArchive(
      archivePath,
      temporaryDirectory,
      'hostile',
      () => undefined,
      [entry()],
    );
    expect(
      (await listedEntries(hostilePath)).filter((item) => item === packed),
    ).toHaveLength(packed === 'File export.json' ? 2 : 1);
    dialogs.chooseImportPath.mockResolvedValueOnce(hostilePath);

    await expect(service.importCampaign()).resolves.toEqual({
      error: {
        code: 'invalid_archive',
        message: 'The selected campaign archive is invalid or incomplete.',
      },
      ok: false,
    });
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value.map((campaign) => campaign.id) : []).toEqual([
      sourceId,
    ]);
  });

  /* Format 20 is the first supported format: the numbers before it were
     written only by development builds, and are refused like any newer one. */
  it.each([1, 19, 21])(
    'rejects archive format %i, which this release does not support',
    async (formatVersion) => {
      const {
        archivePath,
        campaigns,
        dialogs,
        service,
        temporaryDirectory,
      } = await fixture();
      await service.exportCampaign({ id: sourceId });
      const unsupportedPath = await repackArchive(
        archivePath,
        temporaryDirectory,
        'unsupported',
        (directory) => declareFormat(directory, formatVersion),
      );
      dialogs.chooseImportPath.mockResolvedValueOnce(unsupportedPath);

      await expect(service.importCampaign()).resolves.toEqual({
        error: {
          code: 'unsupported_archive',
          message: 'This campaign archive format is not supported.',
        },
        ok: false,
      });
      const listed = await campaigns.list();
      expect(listed.ok ? listed.value.map(({ id }) => id) : []).toEqual([
        sourceId,
      ]);
    },
  );

  it('converts an archive from a superseded format and reports what changed', async () => {
    const {
      archivePath,
      dialogs,
      rootDirectory,
      service,
      temporaryDirectory,
    } = await fixture({ supersededFormat: true });
    await service.exportCampaign({ id: sourceId });
    const supersededPath = await repackArchive(
      archivePath,
      temporaryDirectory,
      'superseded',
      async (directory) => {
        await declareFormat(directory, supersededVersion);
        const connection = new DatabaseSync(
          path.join(directory, 'campaign.sqlite'),
        );
        try {
          writeSupersededShape(connection);
        } finally {
          connection.close();
        }
      },
    );
    dialogs.chooseImportPath.mockResolvedValueOnce(supersededPath);

    await expect(service.importCampaign()).resolves.toEqual({
      ok: true,
      value: {
        campaign: {
          createdAt: '2026-08-01T12:00:00.000Z',
          id: importedId,
          name: 'Iron Meridian (Imported)',
          system: {
            id: 'dnd5e',
            settings: { defaultRulesVersion: '5.5e' },
          },
          updatedAt: now.toISOString(),
        },
        report: {
          sourceRelease: '1.0.0-dev',
          warnings: [restoredSnapshotsWarning, importedIdentityWarning],
        },
      },
    });
    /* Opening validates the whole schema, so this proves the campaign was
       installed in today's shape rather than the one the archive held. */
    CampaignDatabase.open(path.join(rootDirectory, importedId)).close();
  });

  it('refuses an archive whose data is not the format it declares', async () => {
    const {
      archivePath,
      campaigns,
      dialogs,
      service,
      temporaryDirectory,
    } = await fixture({ supersededFormat: true });
    await service.exportCampaign({ id: sourceId });
    const mislabeledPath = await repackArchive(
      archivePath,
      temporaryDirectory,
      'mislabeled',
      (directory) => declareFormat(directory, supersededVersion),
    );
    dialogs.chooseImportPath.mockResolvedValueOnce(mislabeledPath);

    await expect(service.importCampaign()).resolves.toEqual({
      error: {
        code: 'invalid_archive',
        message:
          'This campaign archive’s data does not match the format it declares.',
      },
      ok: false,
    });
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value.map(({ id }) => id) : []).toEqual([
      sourceId,
    ]);
  });

  it('treats canceled dialogs as successful no-ops', async () => {
    const { campaigns, dialogs, service } = await fixture();
    dialogs.chooseExportPath.mockResolvedValueOnce(null);
    dialogs.chooseImportPath.mockResolvedValueOnce(null);

    await expect(service.exportCampaign({ id: sourceId })).resolves.toEqual({
      ok: true,
      value: null,
    });
    await expect(service.importCampaign()).resolves.toEqual({
      ok: true,
      value: null,
    });
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value : []).toHaveLength(1);
  });

  it('reports the reason an archive was turned away, not that something was wrong', async () => {
    const { archivePath, dialogs, service, temporaryDirectory } =
      await fixture();
    await service.exportCampaign({ id: sourceId });
    const strippedDirectory = path.join(temporaryDirectory, 'stripped');
    await mkdir(strippedDirectory);
    await extractTar({
      cwd: strippedDirectory,
      file: archivePath,
      strict: true,
    });
    const assetDirectory = path.join(strippedDirectory, 'content', 'assets');
    for (const entry of await readdir(assetDirectory)) {
      await rm(path.join(assetDirectory, entry), { force: true });
    }
    const strippedPath = path.join(
      temporaryDirectory,
      'stripped.blackbox-campaign',
    );
    await createTar(
      {
        cwd: strippedDirectory,
        file: strippedPath,
        gzip: true,
        portable: true,
        strict: true,
      },
      ['export.json', 'campaign.sqlite', 'content/assets'],
    );
    dialogs.chooseImportPath.mockResolvedValueOnce(strippedPath);

    await expect(service.importCampaign()).resolves.toEqual({
      error: {
        code: 'invalid_archive',
        message: 'This campaign’s Storage files do not match its records.',
      },
      ok: false,
    });
  });

  it('names the game system an archive needs rather than calling it invalid', async () => {
    const { archivePath, dialogs, service, temporaryDirectory } =
      await fixture();
    await service.exportCampaign({ id: sourceId });
    const foreignDirectory = path.join(temporaryDirectory, 'foreign');
    await mkdir(foreignDirectory);
    await extractTar({
      cwd: foreignDirectory,
      file: archivePath,
      strict: true,
    });
    const connection = new DatabaseSync(
      path.join(foreignDirectory, 'campaign.sqlite'),
    );
    connection
      .prepare(
        `UPDATE campaign_system SET system_id = 'pathfinder'
         WHERE singleton = 1`,
      )
      .run();
    connection.close();
    const foreignPath = path.join(
      temporaryDirectory,
      'foreign.blackbox-campaign',
    );
    await createTar(
      {
        cwd: foreignDirectory,
        file: foreignPath,
        gzip: true,
        portable: true,
        strict: true,
      },
      ['export.json', 'campaign.sqlite', 'content/assets'],
    );
    dialogs.chooseImportPath.mockResolvedValueOnce(foreignPath);

    /* Import and salvage reach this through different doors and must give the
       reader the same answer: install a build with the system, not repair a
       file that is not broken. */
    await expect(service.importCampaign()).resolves.toEqual({
      error: {
        code: 'unsupported_system',
        message:
          'This campaign’s game system (“pathfinder”) is not one this ' +
          'version of BlackBox VTT can open.',
      },
      ok: false,
    });
  });

  it('salvages an unreadable campaign directory and trashes what it replaced', async () => {
    const { campaignDirectory, campaigns, rootDirectory, service, trashItem } =
      await fixture({ supersededFormat: true });
    const directory = await layUnreadableCampaign(
      campaignDirectory,
      rootDirectory,
    );
    const before = await campaigns.list();
    expect(before.ok ? before.value.map(({ name }) => name) : []).toContain(
      'Unavailable campaign (55555555)',
    );

    await expect(
      service.salvageCampaign({ id: unreadableId }),
    ).resolves.toEqual({
      ok: true,
      value: {
        campaign: {
          createdAt: '2026-08-01T12:00:00.000Z',
          id: importedId,
          name: 'Lost Meridian',
          system: {
            id: 'dnd5e',
            settings: { defaultRulesVersion: '5.5e' },
          },
          updatedAt: now.toISOString(),
        },
        originalTrashed: true,
        report: {
          detectedFormat: supersededVersion,
          warnings: [restoredSnapshotsWarning, salvagedIdentityWarning],
        },
      },
    });

    expect(trashItem).toHaveBeenCalledWith(directory);
    /* Opening validates the whole schema, so reaching here already proves the
       campaign came back in today's shape rather than the one on disk. */
    const salvagedDatabase = CampaignDatabase.open(
      path.join(rootDirectory, importedId),
    );
    try {
      expect(
        salvagedDatabase.connection
          .prepare(
            `SELECT type_id FROM journal_entries ORDER BY type_id`,
          )
          .all(),
      ).toEqual([
        { type_id: 'dnd5e.character' },
        { type_id: 'dnd5e.spell' },
      ]);
    } finally {
      salvagedDatabase.close();
    }
  });

  it('keeps the unreadable source available when moving it to trash fails', async () => {
    const { campaignDirectory, campaigns, rootDirectory, service } =
      await fixture({ supersededFormat: true });
    await layUnreadableCampaign(campaignDirectory, rootDirectory);
    vi.spyOn(campaigns, 'trash').mockResolvedValue({
      error: {
        code: 'storage_error',
        message: 'Campaign could not be moved to the trash.',
      },
      ok: false,
    });

    const result = await service.salvageCampaign({ id: unreadableId });

    expect(result).toMatchObject({
      ok: true,
      value: {
        originalTrashed: false,
        report: {
          warnings: [
            restoredSnapshotsWarning,
            salvagedIdentityWarning,
            'The unreadable campaign could not be moved to the trash; ' +
              'delete it from the campaign list.',
          ],
        },
      },
    });
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value.map(({ id }) => id) : []).toEqual(
      expect.arrayContaining([unreadableId, importedId]),
    );
  });

  it('refuses a campaign that no superseded format wrote', async () => {
    const { campaignDirectory, campaigns, rootDirectory, service, trashItem } =
      await fixture();
    await layUnreadableCampaign(campaignDirectory, rootDirectory);

    await expect(
      service.salvageCampaign({ id: unreadableId }),
    ).resolves.toEqual({
      error: {
        code: 'unsalvageable',
        message:
          'This campaign’s structure matches no earlier release that ' +
          'Salvage can convert.',
      },
      ok: false,
    });
    expect(trashItem).not.toHaveBeenCalled();
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value.map(({ id }) => id) : []).toEqual(
      expect.arrayContaining([unreadableId, sourceId]),
    );
  });

  it('refuses a campaign whose structure is already current', async () => {
    const { campaigns, service, trashItem } = await fixture();

    await expect(service.salvageCampaign({ id: sourceId })).resolves.toEqual({
      error: {
        code: 'unsalvageable',
        message:
          'This campaign’s structure is already current, so an outdated ' +
          'format is not what makes it unreadable.',
      },
      ok: false,
    });
    /* A refusal costs the Game Master nothing: the campaign it declined to
       rebuild is still exactly where it was. */
    expect(trashItem).not.toHaveBeenCalled();
    const listed = await campaigns.list();
    expect(listed.ok ? listed.value.map(({ id }) => id) : []).toEqual([
      sourceId,
    ]);
  });

  it('names the game system it cannot open rather than refusing blankly', async () => {
    const { campaignDirectory, rootDirectory, service } = await fixture({
      supersededFormat: true,
    });
    const directory = await layUnreadableCampaign(
      campaignDirectory,
      rootDirectory,
    );
    const connection = new DatabaseSync(
      path.join(directory, 'campaign.sqlite'),
    );
    connection
      .prepare(
        `UPDATE campaign_system SET system_id = 'pathfinder'
         WHERE singleton = 1`,
      )
      .run();
    connection.close();

    await expect(
      service.salvageCampaign({ id: unreadableId }),
    ).resolves.toEqual({
      error: {
        code: 'unsupported_system',
        message:
          'This campaign’s game system (“pathfinder”) is not one this ' +
          'version of BlackBox VTT can open.',
      },
      ok: false,
    });
  });

  it('marks a salvaged copy as salvaged when its name is already taken', async () => {
    const { campaignDirectory, rootDirectory, service } = await fixture({
      supersededFormat: true,
    });
    await layUnreadableCampaign(
      campaignDirectory,
      rootDirectory,
      'Iron Meridian',
    );

    await expect(
      service.salvageCampaign({ id: unreadableId }),
    ).resolves.toMatchObject({
      ok: true,
      value: { campaign: { name: 'Iron Meridian (Salvaged)' } },
    });
  });

  it('refuses a campaign that is not there', async () => {
    const { service } = await fixture();

    await expect(
      service.salvageCampaign({ id: unreadableId }),
    ).resolves.toEqual({
      error: { code: 'not_found', message: 'Campaign could not be found.' },
      ok: false,
    });
  });
});
