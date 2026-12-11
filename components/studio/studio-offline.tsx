import { useEffect, useState } from "react";
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { countOfflineQueue, enqueueOfflineOperation } from "@/lib/offline-sync";

const DRAFTS_KEY = "studio.bangalimin.offline-drafts.v1";
const MAX_DRAFTS = 30;
const MAX_TITLE = 120;
const MAX_BODY = 20_000;

type OfflineDraft = {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
  version?: number;
};

type Props = {
  visible: boolean;
  onClose: () => void;
};

function parseDrafts(value: string | null): OfflineDraft[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is OfflineDraft => {
      if (!item || typeof item !== "object") return false;
      const draft = item as Partial<OfflineDraft>;
      return (
        typeof draft.id === "string" &&
        typeof draft.title === "string" &&
        typeof draft.body === "string" &&
        typeof draft.updatedAt === "string"
      );
    });
  } catch {
    return [];
  }
}

export default function StudioOffline({ visible, onClose }: Props) {
  const [drafts, setDrafts] = useState<OfflineDraft[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [pendingSync, setPendingSync] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    AsyncStorage.getItem(DRAFTS_KEY)
      .then((value) => {
        if (mounted) setDrafts(parseDrafts(value));
      })
      .catch(() => {
        if (mounted) setMessage("Draft lokal belum dapat dibaca.");
      });
    countOfflineQueue().then((count) => {
      if (mounted) setPendingSync(count);
    });
    return () => {
      mounted = false;
    };
  }, [visible]);

  function newDraft() {
    setSelectedId(null);
    setTitle("");
    setBody("");
    setMessage("");
  }

  function openDraft(draft: OfflineDraft) {
    setSelectedId(draft.id);
    setTitle(draft.title);
    setBody(draft.body);
    setMessage("Draft dibuka dari perangkat.");
  }

  async function persist(next: OfflineDraft[]) {
    await AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(next));
    setDrafts(next);
  }

  async function saveDraft() {
    const cleanTitle = title.trim().slice(0, MAX_TITLE) || "Draft tanpa judul";
    const cleanBody = body.slice(0, MAX_BODY);
    if (!cleanBody.trim()) {
      setMessage("Isi draft masih kosong.");
      return;
    }
    setLoading(true);
    try {
      const now = new Date().toISOString();
      const id = selectedId ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const baseVersion = selectedId
        ? drafts.find((draft) => draft.id === selectedId)?.version ?? 0
        : 0;
      const nextDraft: OfflineDraft = {
        id,
        title: cleanTitle,
        body: cleanBody,
        updatedAt: now,
        version: baseVersion,
      };
      const next = [nextDraft, ...drafts.filter((draft) => draft.id !== id)].slice(
        0,
        MAX_DRAFTS,
      );
      await persist(next);
      await enqueueOfflineOperation("draft.upsert", {
        draftId: id,
        title: cleanTitle,
        body: cleanBody,
        updatedAt: now,
        baseVersion,
      });
      setPendingSync((count) => count + 1);
      setSelectedId(id);
      setMessage("Tersimpan di perangkat. Belum tersinkron ke server.");
    } catch {
      setMessage("Draft tidak dapat disimpan. Periksa ruang penyimpanan perangkat.");
    } finally {
      setLoading(false);
    }
  }

  function removeDraft(draft: OfflineDraft) {
    Alert.alert("Hapus draft lokal?", draft.title, [
      { text: "Batal", style: "cancel" },
      {
        text: "Hapus",
        style: "destructive",
        onPress: () => {
          void persist(drafts.filter((item) => item.id !== draft.id)).then(() => {
              void enqueueOfflineOperation("draft.delete", {
                draftId: draft.id,
                baseVersion: draft.version ?? 0,
              }).then(
              () => setPendingSync((count) => count + 1),
            );
            if (selectedId === draft.id) newDraft();
            setMessage("Draft dihapus dari perangkat.");
          });
        },
      },
    ]);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.heading}>
            <View style={styles.headingCopy}>
              <Text style={styles.eyebrow}>OFFLINE-FIRST</Text>
              <Text style={styles.title}>Ruang offline</Text>
            </View>
            <Pressable accessibilityLabel="Tutup ruang offline" onPress={onClose} style={styles.close}>
              <Text style={styles.closeText}>Tutup</Text>
            </Pressable>
          </View>
          <Text style={styles.body}>
            Simpan draft teks langsung di perangkat saat server belum tersedia. Antrian akan dicoba otomatis saat session dan koneksi server tersedia.
          </Text>
          <Text style={styles.queueNote}>
            Antrian lokal: {pendingSync} operasi. Operasi konflik tetap tersimpan untuk ditinjau.
          </Text>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
            <Text style={styles.label}>Judul draft</Text>
            <TextInput
              value={title}
              onChangeText={setTitle}
              maxLength={MAX_TITLE}
              placeholder="Contoh: ide naskah besok"
              placeholderTextColor="#777792"
              style={styles.input}
            />
            <Text style={styles.label}>Isi draft</Text>
            <TextInput
              value={body}
              onChangeText={setBody}
              maxLength={MAX_BODY}
              multiline
              textAlignVertical="top"
              placeholder="Tulis ide, naskah, atau catatan Anda…"
              placeholderTextColor="#777792"
              style={[styles.input, styles.textarea]}
            />
            {!!message && <Text style={styles.message}>{message}</Text>}
            <View style={styles.actions}>
              <Pressable onPress={newDraft} style={styles.secondary}>
                <Text style={styles.buttonText}>Draft baru</Text>
              </Pressable>
              <Pressable disabled={loading} onPress={() => void saveDraft()} style={styles.primary}>
                <Text style={styles.buttonText}>{loading ? "Menyimpan…" : "Simpan lokal"}</Text>
              </Pressable>
            </View>
            <Text style={styles.sectionTitle}>Draft di perangkat ({drafts.length})</Text>
            {drafts.length === 0 ? (
              <Text style={styles.empty}>Belum ada draft lokal.</Text>
            ) : (
              drafts.map((draft) => (
                <View key={draft.id} style={styles.draftRow}>
                  <Pressable onPress={() => openDraft(draft)} style={styles.draftCopy}>
                    <Text numberOfLines={1} style={styles.draftTitle}>{draft.title}</Text>
                    <Text numberOfLines={1} style={styles.draftPreview}>{draft.body}</Text>
                    <Text style={styles.draftDate}>{new Date(draft.updatedAt).toLocaleString("id-ID")}</Text>
                  </Pressable>
                  <Pressable accessibilityLabel={`Hapus ${draft.title}`} onPress={() => removeDraft(draft)} style={styles.delete}>
                    <Text style={styles.deleteText}>Hapus</Text>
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
  sheet: {
    maxHeight: "94%",
    backgroundColor: "#111126",
    padding: 22,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingBottom: 32,
  },
  heading: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headingCopy: { flex: 1 },
  eyebrow: { color: "#59dcff", fontSize: 11, letterSpacing: 2, marginBottom: 8 },
  title: { color: "#fff", fontSize: 27, fontWeight: "700" },
  close: { paddingVertical: 8, paddingHorizontal: 10, backgroundColor: "#303048", borderRadius: 9 },
  closeText: { color: "#d9d9ef", fontWeight: "700", fontSize: 12 },
  body: { color: "#babacd", fontSize: 13, lineHeight: 20, marginTop: 12, marginBottom: 10 },
  queueNote: { color: "#ffd28a", fontSize: 11, lineHeight: 17, marginBottom: 4 },
  scroll: { paddingBottom: 24 },
  label: { color: "#eee", fontSize: 13, marginTop: 12, marginBottom: 7 },
  input: { color: "#fff", borderColor: "#44445c", borderWidth: 1, borderRadius: 12, padding: 13, backgroundColor: "#070719" },
  textarea: { minHeight: 150 },
  message: { color: "#9deaff", fontSize: 12, lineHeight: 18, marginTop: 10 },
  actions: { flexDirection: "row", gap: 10, marginTop: 14 },
  secondary: { padding: 13, borderRadius: 11, backgroundColor: "#303048", flex: 1, alignItems: "center" },
  primary: { padding: 13, borderRadius: 11, backgroundColor: "#743cff", flex: 1.4, alignItems: "center" },
  buttonText: { color: "#fff", fontWeight: "700" },
  sectionTitle: { color: "#fff", fontSize: 14, fontWeight: "700", marginTop: 24, marginBottom: 8 },
  empty: { color: "#777792", fontSize: 13, paddingVertical: 10 },
  draftRow: { flexDirection: "row", alignItems: "center", gap: 10, borderTopWidth: 1, borderTopColor: "#282841", paddingVertical: 12 },
  draftCopy: { flex: 1 },
  draftTitle: { color: "#fff", fontWeight: "700", fontSize: 13 },
  draftPreview: { color: "#b5b5ca", fontSize: 12, marginTop: 4 },
  draftDate: { color: "#777792", fontSize: 10, marginTop: 5 },
  delete: { padding: 9 },
  deleteText: { color: "#ff9eaa", fontSize: 12, fontWeight: "700" },
});
