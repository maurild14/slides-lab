import path from "node:path";
import { mutateData, readDataSafe } from "./data";

const FILE = "upload-names.json";
type Names = Record<string, string>;

// Only the generated filename belongs in a URL or on disk. Original names
// are display labels and may contain spaces, accents or path separators.
export async function saveUploadName(filename: string, name: string): Promise<void> {
  await mutateData<Names, void>(FILE, {}, names => {
    names[filename] = path.win32.basename(name) || filename;
  });
}

export async function uploadNames(): Promise<Names> {
  return readDataSafe<Names>(FILE, {});
}
