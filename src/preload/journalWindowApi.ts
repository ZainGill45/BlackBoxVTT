import {
  journalWindowIpcChannels,
  type JournalWindowApi,
} from '../shared/journalWindows';

type IpcInvoke = (channel: string, input: unknown) => Promise<unknown>;

export function createJournalWindowApi(invoke: IpcInvoke): JournalWindowApi {
  return {
    closeCampaign: (input) =>
      invoke(journalWindowIpcChannels.closeCampaign, input) as Promise<void>,
    focusEntry: (input) =>
      invoke(
        journalWindowIpcChannels.focusEntry,
        input,
      ) as ReturnType<JournalWindowApi['focusEntry']>,
    openEntry: (input) =>
      invoke(
        journalWindowIpcChannels.openEntry,
        input,
      ) as ReturnType<JournalWindowApi['openEntry']>,
  };
}
