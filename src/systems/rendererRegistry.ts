import { File } from 'lucide-react';
import { createElement } from 'react';
import type { CampaignSystemState } from '../shared/gameSystems';
import type { JournalWindowGeometry } from '../shared/journalWindows';
import { getJournalEntryTypeDefinition } from './catalog';
import { dnd5eRenderer } from './dnd5e/renderer/definition';
import type {
  DetachedSystemJournalEntryRendererProps,
  GameSystemRendererDefinition,
  JournalEntryTypeRendererDefinition,
  SystemJournalEntryRendererProps,
} from './rendererTypes';

export type {
  DetachedSystemJournalEntryRendererProps,
  SystemJournalEntryRendererProps,
} from './rendererTypes';

/** Every bundled system's renderer half, matched to the catalog by system id. */
const SYSTEM_RENDERERS: readonly GameSystemRendererDefinition[] = [
  dnd5eRenderer,
];

export function listGameSystemRendererDefinitions():
  readonly GameSystemRendererDefinition[] {
  return SYSTEM_RENDERERS;
}

/**
 * The campaign system's renderer for one entry type, or null. A type the
 * catalog does not offer this campaign never renders, even if some bundled
 * system registered a component for it.
 */
export function getJournalEntryTypeRenderer(
  system: CampaignSystemState,
  typeId: string,
): JournalEntryTypeRendererDefinition | null {
  if (!getJournalEntryTypeDefinition(system, typeId)) return null;
  const renderer = SYSTEM_RENDERERS.find(({ id }) => id === system.id);
  return renderer && Object.hasOwn(renderer.journalEntryTypes, typeId)
    ? renderer.journalEntryTypes[typeId]
    : null;
}

export function hasSystemJournalEntryRenderer(
  system: CampaignSystemState,
  typeId: string,
): boolean {
  return getJournalEntryTypeRenderer(system, typeId) !== null;
}

export function hasDetachedSystemJournalEntryRenderer(
  system: CampaignSystemState,
  typeId: string,
): boolean {
  return Boolean(getJournalEntryTypeRenderer(system, typeId)?.detached);
}

export function measureDetachedSystemJournalEntry(
  system: CampaignSystemState,
  typeId: string,
): JournalWindowGeometry | null {
  return getJournalEntryTypeRenderer(system, typeId)?.detached?.measure() ??
    null;
}

export function SystemJournalEntryIcon({
  system,
  typeId,
}: {
  system: CampaignSystemState;
  typeId: string;
}) {
  return createElement(
    getJournalEntryTypeRenderer(system, typeId)?.Icon ?? File,
    { 'aria-hidden': true, size: '1.625rem', strokeWidth: 1.4 },
  );
}

export function SystemJournalEntryModal(props: SystemJournalEntryRendererProps) {
  const renderer = getJournalEntryTypeRenderer(props.system, props.entry.typeId);
  return renderer ? createElement(renderer.Sheet, props) : null;
}

export function DetachedSystemJournalEntry(
  props: DetachedSystemJournalEntryRendererProps,
) {
  const detached = getJournalEntryTypeRenderer(
    props.system,
    props.entry.typeId,
  )?.detached;
  return detached ? createElement(detached.Sheet, props) : null;
}
