import { FileUser, ScrollText } from 'lucide-react';
import type { GameSystemRendererDefinition } from '../../rendererTypes';
import { dnd5eSystem } from '../definition';
import {
  DND5E_CHARACTER_ENTRY_TYPE_ID,
  DND5E_SPELL_ENTRY_TYPE_ID,
} from '../ids';
import {
  CharacterSheetDetached,
  CharacterSheetModal,
  measureCharacterSheetModal,
} from './CharacterSheetModal';
import { SpellSheetModal } from './SpellSheetModal';

export const dnd5eRenderer = {
  id: dnd5eSystem.id,
  journalEntryTypes: {
    [DND5E_CHARACTER_ENTRY_TYPE_ID]: {
      detached: {
        measure: measureCharacterSheetModal,
        Sheet: CharacterSheetDetached,
      },
      Icon: FileUser,
      Sheet: CharacterSheetModal,
    },
    [DND5E_SPELL_ENTRY_TYPE_ID]: {
      Icon: ScrollText,
      Sheet: SpellSheetModal,
    },
  },
} satisfies GameSystemRendererDefinition;
