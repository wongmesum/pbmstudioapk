import { useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { DEFAULT_STUDIO_URL, normalizeStudioUrl } from "@/lib/studio-policy";

type Props = {
  visible: boolean;
  url: string;
  onClose: () => void;
  onSave: (url: string) => Promise<void>;
};
export default function StudioSettings({
  visible,
  url,
  onClose,
  onSave,
}: Props) {
  const [draft, setDraft] = useState(url);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function save() {
    try {
      setSaving(true);
      const next = normalizeStudioUrl(draft);
      await onSave(next);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Alamat tidak dapat disimpan.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={styles.eyebrow}>PENGATURAN ANDROID</Text>
            <Text style={styles.title}>Koneksi studio</Text>
            <Text style={styles.body}>
              Aplikasi memakai server Studio Bangalimin untuk login, lisensi,
              AI, dan render. Koneksi harus HTTPS.
            </Text>
            <Text style={styles.label}>Alamat halaman studio</Text>
            <TextInput
              accessibilityLabel="Alamat server HTTPS"
              value={draft}
              onChangeText={setDraft}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={styles.input}
            />
            {!!error && (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            )}
            <Pressable
              onPress={() => setDraft(DEFAULT_STUDIO_URL)}
              style={styles.textButton}
            >
              <Text style={styles.link}>Gunakan server asli</Text>
            </Pressable>
            <View style={styles.note}>
              <Text style={styles.body}>
                Mikrofon: Android meminta izin saat fitur rekam digunakan. Jika
                pernah ditolak, aktifkan di Pengaturan Android → Aplikasi →
                Studio Bangalimin → Izin.
              </Text>
              <Text style={styles.body}>
                Berkas: pilih audio, gambar, atau video dari pemilih Android.
                Untuk ekspor hingga 32 MB, pilih folder penyimpanan; berkas
                besar dapat diekspor melalui browser. Dukungan render lokal
                bergantung pada WebView dan RAM perangkat.
              </Text>
            </View>
            <View style={styles.actions}>
              <Pressable
                disabled={saving}
                onPress={onClose}
                style={styles.secondary}
              >
                <Text style={styles.buttonText}>Tutup</Text>
              </Pressable>
              <Pressable
                disabled={saving}
                onPress={save}
                style={[styles.primary, saving && { opacity: 0.5 }]}
              >
                <Text style={styles.buttonText}>
                  {saving ? "Menyimpan…" : "Simpan & buka"}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "#000a", justifyContent: "flex-end" },
  sheet: {
    maxHeight: "90%",
    backgroundColor: "#111126",
    padding: 24,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingBottom: 40,
  },
  eyebrow: {
    color: "#59dcff",
    fontSize: 11,
    letterSpacing: 2,
    marginBottom: 10,
  },
  title: { color: "#fff", fontSize: 27, fontWeight: "700", marginBottom: 14 },
  body: { color: "#babacd", fontSize: 14, lineHeight: 22, marginBottom: 12 },
  label: { color: "#eee", fontSize: 13, marginTop: 8, marginBottom: 8 },
  input: {
    color: "#fff",
    borderColor: "#44445c",
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    backgroundColor: "#070719",
  },
  error: { color: "#ffaaaa", marginTop: 10 },
  textButton: { paddingVertical: 14 },
  link: { color: "#7be7ff" },
  note: {
    padding: 16,
    backgroundColor: "#1b1b33",
    borderRadius: 12,
    marginBottom: 16,
  },
  actions: { flexDirection: "row", gap: 12 },
  secondary: {
    padding: 14,
    borderRadius: 12,
    backgroundColor: "#303048",
    flex: 1,
    alignItems: "center",
  },
  primary: {
    padding: 14,
    borderRadius: 12,
    backgroundColor: "#743cff",
    flex: 2,
    alignItems: "center",
  },
  buttonText: { color: "white", fontWeight: "700" },
});
