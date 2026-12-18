import { describe, expect, it } from 'vitest';
import { createSystemState } from '../../../systems/types';
import {
  createDefaultCampaignSystemState,
  getGameSystemDefinition,
  listGameSystemDefinitions,
} from '../../../systems/catalog';
import {
  getJournalEntryTypeRenderer,
  hasDetachedSystemJournalEntryRenderer,
  listGameSystemRendererDefinitions,
  measureDetachedSystemJournalEntry,
} from '../../../systems/rendererRegistry';
import { JOURNAL_ENTRY_TYPE_NOTE } from '../../../shared/journal';

describe('system renderer registry', () => {
  it('pairs every bundled system with exactly one renderer half', () => {
    const systemIds = listGameSystemDefinitions().map(({ id }) => id);
    const rendererIds = listGameSystemRendererDefinitions().map(({ id }) => id);
    expect(new Set(rendererIds).size).toBe(rendererIds.length);
    expect([...rendererIds].sort()).toEqual([...systemIds].sort());
  });

  it('renders every entry type a system defines and nothing it does not', () => {
    for (const renderer of listGameSystemRendererDefinitions()) {
      const definition = getGameSystemDefinition(renderer.id)!;
      const system = createSystemState(definition);
      const definedTypeIds = definition.journalEntryTypes.map(({ id }) => id);
      expect(Object.keys(renderer.journalEntryTypes).sort())
        .toEqual([...definedTypeIds].sort());
      for (const typeId of definedTypeIds) {
        expect(getJournalEntryTypeRenderer(system, typeId)).toBe(
          renderer.journalEntryTypes[typeId],
        );
      }
    }
  });

  it('leaves the core Note to core and refuses types outside the campaign system', () => {
    const system = createDefaultCampaignSystemState()!;
    expect(getJournalEntryTypeRenderer(system, JOURNAL_ENTRY_TYPE_NOTE)).toBeNull();
    expect(getJournalEntryTypeRenderer(system, 'unknown.type')).toBeNull();
    expect(getJournalEntryTypeRenderer(
      { id: 'unknown', settings: {} },
      'dnd5e.character',
    )).toBeNull();
    /* Settings the system rejects leave only core types in the catalog, so the
       system's sheets must not open either. */
    expect(getJournalEntryTypeRenderer(
      { id: system.id, settings: { defaultRulesVersion: 'invalid' } },
      'dnd5e.character',
    )).toBeNull();
  });

  it('offers a detached window only where the system provides one', () => {
    const system = createDefaultCampaignSystemState()!;
    expect(hasDetachedSystemJournalEntryRenderer(system, 'dnd5e.character'))
      .toBe(true);
    expect(measureDetachedSystemJournalEntry(system, 'dnd5e.character'))
      .toEqual(expect.objectContaining({
        contentHeight: expect.any(Number),
        contentWidth: expect.any(Number),
        rootFontSize: expect.any(Number),
      }));
    expect(hasDetachedSystemJournalEntryRenderer(system, 'dnd5e.spell'))
      .toBe(false);
    expect(measureDetachedSystemJournalEntry(system, 'dnd5e.spell')).toBeNull();
  });
});
