import type { CampaignSystemState } from './gameSystems';
import type {
  JournalApi,
  SystemJournalEntry,
} from './journal';
import type { NetworkApi } from './network';
import type { Result } from './result';
import type { AssetApi } from './assets';

export const journalWindowIpcChannels = {
  bootstrapEntry: 'journal-window:bootstrap-entry',
  closeCampaign: 'journal-window:close-campaign',
  closeEntry: 'journal-window:close-entry',
  closeRequested: 'journal-window:close-requested',
  focusEntry: 'journal-window:focus-entry',
  openEntry: 'journal-window:open-entry',
  ready: 'journal-window:ready',
  setTitle: 'journal-window:set-title',
} as const;

export interface JournalWindowGeometry {
  contentHeight: number;
  contentWidth: number;
  rootFontSize: number;
}

export interface JournalWindowEntryInput {
  campaignId: string;
  entryId: string;
}

export interface OpenJournalWindowInput extends JournalWindowEntryInput {
  geometry: JournalWindowGeometry;
}

export interface CloseJournalWindowsInput {
  campaignId: string;
}

export interface JournalWindowError {
  code:
    | 'invalid_input'
    | 'not_found'
    | 'permission_denied'
    | 'unavailable';
  message: string;
}

export type JournalWindowResult<T> = Result<T, JournalWindowError>;

export interface DetachedEntryContext {
  campaignId: string;
  entry: SystemJournalEntry;
  geometry: JournalWindowGeometry;
  system: CampaignSystemState;
}

/*
 * The capabilities a detached Journal entry window bridges. A system sheet that
 * can detach accepts these narrower APIs so one component serves both the
 * in-window modal and its own window.
 */
export type DetachedEntryJournalApi = Pick<
  JournalApi,
  | 'getEntry'
  | 'list'
  | 'onChanged'
  | 'prepareDelete'
  | 'renameEntry'
  | 'updateEntryData'
>;

export type DetachedEntryAssetApi = Pick<
  AssetApi,
  'getPreview' | 'list' | 'onChanged' | 'releasePreview'
>;

export type DetachedEntryNetworkApi = Pick<
  NetworkApi,
  'sendChatMessage' | 'sendChatRoll'
>;

export interface JournalWindowApi {
  closeCampaign(input: CloseJournalWindowsInput): Promise<void>;
  focusEntry(
    input: JournalWindowEntryInput,
  ): Promise<JournalWindowResult<boolean>>;
  openEntry(
    input: OpenJournalWindowInput,
  ): Promise<JournalWindowResult<'focused' | 'opened'>>;
}

export interface DetachedEntryHostApi {
  bootstrap(): Promise<JournalWindowResult<DetachedEntryContext>>;
  close(): void;
  onCloseRequested(listener: () => void): () => void;
  ready(): void;
  setTitle(title: string): void;
}

export interface DetachedEntryApi {
  assets: DetachedEntryAssetApi;
  host: DetachedEntryHostApi;
  journal: DetachedEntryJournalApi;
  network: DetachedEntryNetworkApi;
}
