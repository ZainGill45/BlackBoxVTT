import { expect, test, type Page } from '@playwright/test';
import { AppFixture } from './support/app';
import { createAndOpenCampaign, openTab } from './support/flows';

const CAMPAIGN = 'Spell List Archive';
const SPELL_COUNT = 30;

/**
 * Gives the campaign's Character more Spells than its sheet can show at once,
 * through the same Journal bridge the sheet itself uses.
 */
async function seedCharacterWithSpells(page: Page): Promise<string> {
  return page.evaluate(async ({ campaignName, count }) => {
    const { campaigns, journal } = window.blackBox;
    const listed = await campaigns.list();
    const campaign = listed.ok
      ? listed.value.find(({ name }) => name === campaignName)
      : undefined;
    if (!campaign) throw new Error('The campaign was not listed.');
    const campaignId = campaign.id;
    const spellIds: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      const spell = await journal.createEntry({ campaignId, typeId: 'dnd5e.spell' });
      if (!spell.ok) throw new Error(spell.error.message);
      const renamed = await journal.renameEntry({
        campaignId,
        entryId: spell.value.id,
        expectedRevision: spell.value.revision,
        name: `Spell ${String(index).padStart(2, '0')}`,
      });
      if (!renamed.ok) throw new Error(renamed.error.message);
      spellIds.push(spell.value.id);
    }
    const character = await journal.createEntry({
      campaignId,
      typeId: 'dnd5e.character',
    });
    if (!character.ok) throw new Error(character.error.message);
    if (character.value.kind !== 'system') throw new Error('A Character is a system entry.');
    const data = character.value.data as { spellcasting: Record<string, unknown> };
    const updated = await journal.updateEntryData({
      campaignId,
      data: {
        ...data,
        spellcasting: {
          ...data.spellcasting,
          spells: spellIds.map((entryId) => ({ entryId, preparation: 'unprepared' })),
        },
      },
      entryId: character.value.id,
      expectedRevision: character.value.revision,
    });
    if (!updated.ok) throw new Error(updated.error.message);
    return updated.value.name;
  }, { campaignName: CAMPAIGN, count: SPELL_COUNT });
}

test.describe('character spell list', () => {
  const apps = new AppFixture();

  test.afterEach(() => apps.disposeAll());

  test('scrolls a list longer than the sheet so every spell can be reached', async () => {
    const { window } = await apps.launch();
    await createAndOpenCampaign(window, CAMPAIGN);
    const characterName = await seedCharacterWithSpells(window);

    await openTab(window, 'Journal');
    const group = window.locator('button[aria-expanded]', { hasText: 'Characters' });
    if (await group.getAttribute('aria-expanded') === 'false') await group.click();
    await window.getByRole('button', { exact: true, name: `Open ${characterName}` }).click();
    const sheet = window.getByRole('dialog', { name: `${characterName} character sheet` });
    await sheet.getByRole('tab', { name: 'Spells' }).click();

    const list = sheet.getByRole('region', { name: 'Character spell list' });
    const lastSpell = list.getByRole('button', { name: `View Spell ${SPELL_COUNT}` });
    await expect(list.getByRole('button', { name: 'View Spell 01' })).toBeInViewport();
    await expect(lastSpell).toBeAttached();
    await expect(lastSpell).not.toBeInViewport();

    await list.hover();
    await window.mouse.wheel(0, 5000);
    await expect(lastSpell).toBeInViewport();
  });
});
