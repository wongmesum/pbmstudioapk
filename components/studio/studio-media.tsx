import { useEffect, useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { countOfflineQueue, enqueueOfflineOperation } from "@/lib/offline-sync";

const MEDIA_KEY = "studio.bangalimin.offline-media.v1";
const MEDIA_DIR = `${FileSystem.documentDirectory ?? ""}offline-media/`;
const MAX_MEDIA_ITEMS = 100;

type LocalMedia = {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  uri: string;
  importedAt: string;
  version?: number;
};

type Props = {
  visible: boolean;
  onClose: () => void;
};

function parseMedia(value: string | null): LocalMedia[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is LocalMedia => {
      if (!item || typeof item !== "object") return false;
      const media = item as Partial<LocalMedia>;
      return (
        typeof media.id === "string" &&
        typeof media.name === "string" &&
        typeof media.mimeType === "string" &&
        typeof media.uri === "string" &&
        typeof media.importedAt === "string"
      );
    });
  } catch {
    return [];
  }
}

function safeName(value: string): string {
  return (
    value
      .split(/[\\/]/)
      .pop()
      ?.replace(/[^a-zA-Z0-9._-]/g, "_")
      .slice(0, 120) || "media"
  );
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes < 1024) return bytes ? `${bytes} B` : "ukuran tidak tersedia";
  const units = ["KB", "MB", "GB"];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export default function StudioMedia({ visible, onClose }: Props) {
  const [media, setMedia] = useState<LocalMedia[]>([]);
  const [message, setMessage] = useState("");
  const [pendingSync, setPendingSync] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    AsyncStorage.getItem(MEDIA_KEY)
      .then((value) => {
        if (mounted) setMedia(parseMedia(value));
      })
      .catch(() => {
        if (mounted) setMessage("Pustaka media lokal belum dapat dibaca.");
      });
    countOfflineQueue().then((count) => {
      if (mounted) setPendingSync(count);
    });
    return () => {
      mounted = false;
    };
  }, [visible]);

  async function persist(next: LocalMedia[]) {
    await AsyncStorage.setItem(MEDIA_KEY, JSON.stringify(next));
    setMedia(next);
  }

  async function importMedia() {
    setMessage("");
    setLoading(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["audio/*", "video/*", "image/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset?.uri) {
        setMessage("Berkas yang dipilih tidak memiliki URI.");
        return;
      }
      if (!FileSystem.documentDirectory) {
        setMessage("Penyimpanan aplikasi tidak tersedia pada perangkat ini.");
        return;
      }
      await FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true });
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const destination = `${MEDIA_DIR}${id}-${safeName(asset.name ?? "media")}`;
      await FileSystem.copyAsync({ from: asset.uri, to: destination });
      const item: LocalMedia = {
        id,
        name: asset.name ?? "Media lokal",
        mimeType: asset.mimeType ?? "application/octet-stream",
        size: asset.size,
        uri: destination,
        importedAt: new Date().toISOString(),
        version: 0,
      };
      await persist([item, ...media].slice(0, MAX_MEDIA_ITEMS));
      await enqueueOfflineOperation("media.register", {
        mediaId: id,
        name: item.name,
        mimeType: item.mimeType,
        size: item.size,
        importedAt: item.importedAt,
        baseVersion: item.version ?? 0,
      });
      setPendingSync((count) => count + 1);
      setMessage("Media disalin ke penyimpanan aplikasi dan siap digunakan offline.");
    } catch {
      setMessage("Media tidak dapat diimpor. Periksa izin dan ruang penyimpanan perangkat.");
    } finally {
      setLoading(false);
    }
  }

  async function removeMedia(item: LocalMedia) {
    try {
      await FileSystem.deleteAsync(item.uri, { idempotent: true });
      await persist(media.filter((entry) => entry.id !== item.id));
      await enqueueOfflineOperation("media.delete", {
        mediaId: item.id,
        baseVersion: item.version ?? 0,
      });
      setPendingSync((count) => count + 1);
      setMessage("Media dihapus dari perangkat.");
    } catch {
      setMessage("Media belum dapat dihapus. Coba lagi.");
    }
  }

  function confirmRemove(item: LocalMedia) {
    Alert.alert("Hapus media lokal?", item.name, [
      { text: "Batal", style: "cancel" },
      { text: "Hapus", style: "destructive", onPress: () => void removeMedia(item) },
    ]);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.heading}>
            <View style={styles.headingCopy}>
              <Text style={styles.eyebrow}>OFFLINE MEDIA</Text>
              <Text style={styles.title}>Media lokal</Text>
            </View>
            <Pressable accessibilityLabel="Tutup media lokal" onPress={onClose} style={styles.close}>
              <Text style={styles.closeText}>Tutup</Text>
            </Pressable>
          </View>
          <Text style={styles.body}>
            Impor audio, video, atau gambar ke penyimpanan aplikasi. Upload berjalan otomatis saat session dan koneksi server tersedia.
          </Text>
          <Text style={styles.queueNote}>
            Antrian lokal: {pendingSync} operasi. File yang gagal di-upload tetap tersimpan di perangkat.
          </Text>
          <Pressable disabled={loading} onPress={() => void importMedia()} style={styles.primary}>
            <Text style={styles.buttonText}>{loading ? "Mengimpor…" : "Impor dari perangkat"}</Text>
          </Pressable>
          {!!message && <Text style={styles.message}>{message}</Text>}
          <Text style={styles.sectionTitle}>Tersimpan offline ({media.length})</Text>
          <ScrollView contentContainerStyle={styles.scroll}>
            {media.length === 0 ? (
              <Text style={styles.empty}>Belum ada media lokal.</Text>
            ) : (
              media.map((item) => (
                <View key={item.id} style={styles.row}>
                  <View style={styles.copy}>
                    <Text numberOfLines={1} style={styles.name}>{item.name}</Text>
                    <Text style={styles.meta}>{item.mimeType} · {formatSize(item.size)}</Text>
                    <Text style={styles.meta}>{new Date(item.importedAt).toLocaleString("id-ID")}</Text>
                  </View>
                  <Pressable onPress={() => void Linking.openURL(item.uri)} style={styles.action}>
                    <Text style={styles.open}>Buka</Text>
                  </Pressable>
                  <Pressable accessibilityLabel={`Hapus ${item.name}`} onPress={() => confirmRemove(item)} style={styles.action}>
                    <Text style={styles.delete}>Hapus</Text>
                  </Pressable>
                </View>
              ))
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "#000b", justifyContent: "flex-end" },
  sheet: { maxHeight: "94%", backgroundColor: "#111126", padding: 22, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 32 },
  heading: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headingCopy: { flex: 1 },
  eyebrow: { color: "#59dcff", fontSize: 11, letterSpacing: 2, marginBottom: 8 },
  title: { color: "#fff", fontSize: 27, fontWeight: "700" },
  close: { paddingVertical: 8, paddingHorizontal: 10, backgroundColor: "#303048", borderRadius: 9 },
  closeText: { color: "#d9d9ef", fontWeight: "700", fontSize: 12 },
  body: { color: "#babacd", fontSize: 13, lineHeight: 20, marginTop: 12, marginBottom: 14 },
  primary: { padding: 14, borderRadius: 11, backgroundColor: "#743cff", alignItems: "center" },
  buttonText: { color: "#fff", fontWeight: "700" },
  message: { color: "#9deaff", fontSize: 12, lineHeight: 18, marginTop: 10 },
  queueNote: { color: "#ffd28a", fontSize: 11, lineHeight: 17, marginBottom: 12 },
  sectionTitle: { color: "#fff", fontSize: 14, fontWeight: "700", marginTop: 22, marginBottom: 8 },
  scroll: { paddingBottom: 24 },
  empty: { color: "#777792", fontSize: 13, paddingVertical: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 6, borderTopWidth: 1, borderTopColor: "#282841", paddingVertical: 12 },
  copy: { flex: 1 },
  name: { color: "#fff", fontWeight: "700", fontSize: 13 },
  meta: { color: "#777792", fontSize: 10, marginTop: 4 },
  action: { padding: 8 },
  open: { color: "#9deaff", fontSize: 12, fontWeight: "700" },
  delete: { color: "#ff9eaa", fontSize: 12, fontWeight: "700" },
});
