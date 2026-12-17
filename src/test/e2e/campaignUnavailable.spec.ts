import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { AppFixture } from './support/app';

const unavailableCampaignId = '77777777-7777-4777-8777-777777777777';
const unavailableCampaignName = 'Unavailable campaign (77777777)';
const developmentCampaignId = '88888888-8888-4888-8888-888888888888';
const developmentCampaignName = 'Unavailable campaign (88888888)';

async function campaignsDirectory(prefix: string, id: string) {
  const userDataPath = await mkdtemp(path.join(tmpdir(), prefix));
  const campaignDirectory = path.join(
    userDataPath,
    'data',
    'campaigns',
    id,
  );
  await mkdir(campaignDirectory, { recursive: true });
  return { campaignDirectory, userDataPath };
}

test.describe('unavailable campaign recovery', () => {
  const apps = new AppFixture();

  test.afterEach(() => apps.disposeAll());

  test('offers deletion and salvage, and says why salvage cannot help', async () => {
    const { campaignDirectory, userDataPath } = await campaignsDirectory(
      'blackbox-e2e-unavailable-',
      unavailableCampaignId,
    );
    await writeFile(
      path.join(campaignDirectory, 'campaign.sqlite'),
      'not a canonical campaign database',
    );

    const { window } = await apps.launchInto(userDataPath);
    await window.getByRole('tab', { name: 'Create Campaign' }).click();

    await expect(window.getByText(unavailableCampaignName)).toBeVisible();
    await expect(
      window.getByRole('button', {
        name: `Export ${unavailableCampaignName}`,
      }),
    ).toHaveCount(0);
    await expect(
      window.getByRole('button', { name: `Open ${unavailableCampaignName}` }),
    ).toHaveCount(0);

    await window
      .getByRole('button', { name: `Salvage ${unavailableCampaignName}` })
      .click();
    await expect(window.getByRole('alert')).toContainText(
      'database is damaged and cannot be salvaged',
    );

    await window
      .getByRole('button', { name: `Delete ${unavailableCampaignName}` })
      .click();
    await window
      .getByRole('button', {
        name: `Confirm deletion of ${unavailableCampaignName}`,
      })
      .click();

    await expect(window.getByText(unavailableCampaignName)).toBeHidden();
  });

  test('says why it cannot rebuild a campaign no release it knows wrote', async () => {
    const { campaignDirectory, userDataPath } = await campaignsDirectory(
      'blackbox-e2e-development-',
      developmentCampaignId,
    );
    /* A sound database in a shape no published release wrote, as a
       development build's campaign would be. */
    const database = new DatabaseSync(
      path.join(campaignDirectory, 'campaign.sqlite'),
    );
    database.exec('CREATE TABLE experiment (id TEXT PRIMARY KEY) STRICT');
    database.close();

    const { window } = await apps.launchInto(userDataPath);
    await window.getByRole('tab', { name: 'Create Campaign' }).click();
    await expect(window.getByText(developmentCampaignName)).toBeVisible();

    await window
      .getByRole('button', { name: `Salvage ${developmentCampaignName}` })
      .click();

    await expect(window.getByRole('alert')).toContainText(
      'matches no earlier release that Salvage can convert',
    );
    await expect(window.getByText(developmentCampaignName)).toBeVisible();
  });
});
