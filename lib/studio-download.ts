import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import type { DownloadPayload } from "./studio-policy";

export async function saveStudioDownload(
  file: DownloadPayload,
): Promise<boolean> {
  if (Platform.OS === "android") {
    const permission =
      await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!permission.granted) return false;
    const uri = await FileSystem.StorageAccessFramework.createFileAsync(
      permission.directoryUri,
      file.filename,
      file.mime,
    );
    try {
      await FileSystem.writeAsStringAsync(uri, file.base64, {
        encoding: FileSystem.EncodingType.Base64,
      });
    } catch (error) {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
        () => undefined,
      );
      throw error;
    }
    return true;
  }
  if (!FileSystem.cacheDirectory || !(await Sharing.isAvailableAsync())) {
    throw new Error("Penyimpanan tidak tersedia pada perangkat ini.");
  }
  const uri = FileSystem.cacheDirectory + Date.now() + "-" + file.filename;
  try {
    await FileSystem.writeAsStringAsync(uri, file.base64, {
      encoding: FileSystem.EncodingType.Base64,
    });
    await Sharing.shareAsync(uri, {
      mimeType: file.mime,
      dialogTitle: "Simpan hasil Studio Bangalimin",
    });
    return true;
  } finally {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
      () => undefined,
    );
  }
}
