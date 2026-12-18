import type { ComponentType } from 'react';
import type { AssetApi } from '../shared/assets';
import type { CampaignSystemState } from '../shared/gameSystems';
import type { JournalApi, SystemJournalEntry } from '../shared/journal';
import type {
  DetachedEntryAssetApi,
  DetachedEntryJournalApi,
  DetachedEntryNetworkApi,
  JournalWindowGeometry,
} from '../shared/journalWindows';
import type { NetworkApi } from '../shared/network';

/** What core hands a system sheet opened inside the main window. */
export interface SystemJournalEntryRendererProps {
  assetApi?: AssetApi;
  campaignId: string;
  entry: SystemJournalEntry;
  journalApi: JournalApi;
  networkApi?: NetworkApi;
  onDismiss: () => void;
  onUpdated: (entry: SystemJournalEntry) => void;
  system: CampaignSystemState;
}

/**
 * What core hands a system sheet in a window of its own. The capabilities are
 * the narrower ones the detached preload bridge exposes, and `closeRequestId`
 * advances whenever the operating system asks the window to close.
 */
export interface DetachedSystemJournalEntryRendererProps {
  assetApi?: DetachedEntryAssetApi;
  campaignId: string;
  closeRequestId: number;
  entry: SystemJournalEntry;
  journalApi: DetachedEntryJournalApi;
  networkApi?: DetachedEntryNetworkApi;
  onDismiss: () => void;
  onUpdated: (entry: SystemJournalEntry) => void;
  system: CampaignSystemState;
}

/** The presentation the Journal applies to every entry icon it shows. */
export interface JournalEntryTypeIconProps {
  'aria-hidden': true;
  size: string;
  strokeWidth: number;
}

/**
 * How the renderer shows one system Journal entry type. The process-neutral
 * JournalEntryTypeDefinition owns that type's data and rules; this half owns
 * only its React presentation, so the main process never loads it.
 */
export interface JournalEntryTypeRendererDefinition {
  /** Present only for types that can also open in a window of their own. */
  detached?: {
    /** The window content size, measured the way the in-window sheet lays out. */
    measure(): JournalWindowGeometry;
    Sheet: ComponentType<DetachedSystemJournalEntryRendererProps>;
  };
  Icon: ComponentType<JournalEntryTypeIconProps>;
  Sheet: ComponentType<SystemJournalEntryRendererProps>;
}

/**
 * A bundled system's renderer contribution, keyed by the same system id and
 * entry type ids as its GameSystemDefinition.
 */
export interface GameSystemRendererDefinition {
  id: string;
  journalEntryTypes: Readonly<
    Record<string, JournalEntryTypeRendererDefinition>
  >;
}
