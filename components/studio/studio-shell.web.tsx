import { useState } from "react";
import {
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { getApiBaseUrl } from "@/constants/oauth";
import { DEFAULT_STUDIO_URL } from "@/lib/studio-policy";

export default function StudioWebPreview() {
  const [key, setKey] = useState(0);
  const api = getApiBaseUrl().replace(/\/$/, "");
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <Image
          source={require("@/assets/images/icon.png")}
          style={styles.logo}
        />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>STUDIO BANGALIMIN</Text>
          <Text style={styles.caption}>Pratinjau snapshot aplikasi asli</Text>
        </View>
        <Pressable onPress={() => setKey((v) => v + 1)} style={styles.button}>
          <Text style={styles.link}>Muat ulang</Text>
        </Pressable>
        <Pressable
          onPress={() => void Linking.openURL(DEFAULT_STUDIO_URL)}
          style={styles.button}
        >
          <Text style={styles.link}>Studio online</Text>
        </Pressable>
      </View>
      <View style={styles.banner}>
        <Text style={styles.bannerText}>
          Android memakai server HTTPS asli dan navigasi native. Preview ini
          mempertahankan snapshot; login, AI, dan GPU memerlukan backend
          produksi. Build APK tersedia melalui Dashboard Manus.
        </Text>
      </View>
      {api ? (
        <iframe
          key={key}
          title="Snapshot Studio Bangalimin"
          src={api + "/bangalimin/"}
          style={{
            flex: 1,
            width: "100%",
            height: "100%",
            border: 0,
            background: "#070719",
          }}
          allow="microphone; fullscreen"
        />
      ) : (
        <View style={styles.fallback}>
          <Text style={styles.bannerText}>
            Alamat API preview belum tersedia. Jalankan layanan API dan Metro
            dari proyek terkelola.
          </Text>
        </View>
      )}
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#070719" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#282841",
  },
  logo: { width: 40, height: 40 },
  title: { color: "#fff", fontSize: 14, fontWeight: "800", letterSpacing: 1 },
  caption: { color: "#9292ae", marginTop: 4, fontSize: 12 },
  button: { backgroundColor: "#25253f", padding: 12, borderRadius: 10 },
  link: { color: "#75e1ff", fontSize: 12 },
  banner: {
    backgroundColor: "#18182f",
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  bannerText: { color: "#bdbdd5", fontSize: 12, lineHeight: 19 },
  fallback: { padding: 30 },
});
