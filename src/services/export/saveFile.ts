/**
 * Save a small file the user asked for: a normal download in a browser, Android's Save / Share
 * screen inside the app (a WebView cannot download). Videos use ExportModal's own path, which
 * also shows progress.
 */
import { Capacitor } from '@capacitor/core';
import { saveFileNatively } from './nativeSave';

export interface SaveFileResult {
  ok: boolean;
  message: string;
}

export async function saveUserFile(blob: Blob, fileName: string, noun: string): Promise<SaveFileResult> {
  if (Capacitor.isNativePlatform()) {
    try {
      const [{ Filesystem, Directory }, { Share }] = await Promise.all([
        import('@capacitor/filesystem'),
        import('@capacitor/share'),
      ]);
      const fsApi = {
        writeFile: (o: { path: string; data: string; recursive?: boolean }) =>
          Filesystem.writeFile({ path: o.path, data: o.data, directory: Directory.Cache, recursive: o.recursive }),
        appendFile: (o: { path: string; data: string }) =>
          Filesystem.appendFile({ path: o.path, data: o.data, directory: Directory.Cache }),
        deleteFile: (o: { path: string }) => Filesystem.deleteFile({ path: o.path, directory: Directory.Cache }),
      };
      const out = await saveFileNatively(blob, fileName, fsApi, Share, undefined, undefined, noun);
      return { ok: out.kind === 'shared', message: out.message };
    } catch {
      return { ok: false, message: `The ${noun} could not be saved on this phone. Please try again.` };
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { ok: true, message: `Downloaded ${fileName}` };
}
