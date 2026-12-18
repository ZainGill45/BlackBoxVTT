import { contextBridge, ipcRenderer } from 'electron';
import { createDetachedEntryApi } from './preload/detachedEntryApi';

contextBridge.exposeInMainWorld(
  'blackBoxDetachedEntry',
  createDetachedEntryApi(ipcRenderer),
);
