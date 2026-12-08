import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import * as Crypto from "expo-crypto";
import StudioSettings from "./studio-settings";
import StudioOffline from "./studio-offline";
import StudioMedia from "./studio-media";
import { buildStudioDownloadBridge } from "@/lib/studio-bridge";
import {
  DEFAULT_STUDIO_URL,
  isExternalLink,
  isStudioOrigin,
  normalizeStudioUrl,
  parseDownloadPayload,
} from "@/lib/studio-policy";
import { saveStudioDownload } from "@/lib/studio-download";

const STORAGE_KEY = "studio.bangalimin.https-url.v1";
export default function StudioShell() {
  const webview = useRef<WebView<object>>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const downloading = useRef(false);
  const batchRejected = useRef(false);
  const [bridgeToken, setBridgeToken] = useState(() => Crypto.randomUUID());
  const [url, setUrl] = useState(DEFAULT_STUDIO_URL);
  const [ready, setReady] = useState(false);
  const [key, setKey] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [settings, setSettings] = useState(false);
  const [offline, setOffline] = useState(false);
  const [media, setMedia] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const fail = useCallback(
    (message: string) => {
      clearTimer();
      setLoading(false);
      setError(message);
    },
    [clearTimer],
  );
  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((value) => {
        if (value && mounted) {
          try {
            setUrl(normalizeStudioUrl(value));
          } catch {
            /* Invalid old config falls back to the original HTTPS studio. */
          }
        }
      })
      .catch(() => {
        if (mounted)
          setNotice("Pengaturan belum terbaca; memakai server asli.");
      })
      .finally(() => {
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
      clearTimer();
    };
  }, [clearTimer]);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack && !error) {
        webview.current?.goBack();
        return true;
      }
      return false;
    });
    return () => back.remove();
  }, [canGoBack, error]);
  function reload() {
    clearTimer();
    setBridgeToken(Crypto.randomUUID());
    setError("");
    setLoading(true);
    setCanGoBack(false);
    setOnline(null);
    setKey((value) => value + 1);
  }
  async function configure(next: string) {
    await AsyncStorage.setItem(STORAGE_KEY, next);
    setUrl(next);
    reload();
  }
  async function external(target: string) {
    if (!isExternalLink(target)) {
      Alert.alert(
        "Tautan diblokir",
        "Aplikasi hanya membuka tautan HTTPS, email, dan telepon.",
      );
      return;
    }
    setNotice(
      "Sesi browser terpisah. Untuk menghubungkan provider, buka admin di browser lalu mulai ulang seluruh alurnya di sana.",
    );
    try {
      await Linking.openURL(target);
    } catch {
      Alert.alert(
        "Tidak dapat membuka",
        "Tidak ada aplikasi untuk membuka tautan ini.",
      );
    }
  }
  function acknowledge() {
    downloading.current = false;
    webview.current?.injectJavaScript(
      "window.__studioDownloadAcknowledged && window.__studioDownloadAcknowledged(); true;",
    );
  }
  async function receive(event: WebViewMessageEvent) {
    if (!isStudioOrigin(event.nativeEvent.url, url)) return;
    const raw = event.nativeEvent.data;
    // Validate size before parsing to avoid unbounded native allocations.
    if (raw.length > 45 * 1024 * 1024) {
      setNotice("Berkas terlalu besar. Gunakan browser untuk ekspor.");
      return;
    }
    try {
      const message = JSON.parse(raw);
      if (message.token !== bridgeToken) return;
      if (message.type === "download-start") {
        batchRejected.current = false;
        setNotice("Menyiapkan hasil unduhan…");
        return;
      }
      if (message.type === "download-busy") {
        batchRejected.current = true;
        setNotice(
          "Ekspor massal belum didukung. Ulangi berkas lainnya satu per satu.",
        );
        return;
      }
      if (message.type === "download-error") {
        setNotice(String(message.message || "Unduhan gagal.").slice(0, 300));
        return;
      }
      if (message.type !== "download") return;
      if (downloading.current) {
        setNotice(
          "Selesaikan penyimpanan yang sedang terbuka; ulangi ekspor lainnya satu per satu.",
        );
        return;
      }
      const file = parseDownloadPayload(raw);
      downloading.current = true;
      Alert.alert(
        "Simpan hasil studio",
        file.filename + "\nPilih folder tujuan pada perangkat Android.",
        [
          {
            text: "Batal",
            style: "cancel",
            onPress: () => {
              acknowledge();
              setNotice("Penyimpanan dibatalkan.");
            },
          },
          {
            text: "Pilih folder",
            onPress: () => {
              void saveStudioDownload(file)
                .then((saved) =>
                  setNotice(
                    (saved
                      ? "Hasil tersimpan di folder pilihan Anda."
                      : "Penyimpanan dibatalkan.") +
                      (batchRejected.current
                        ? " Ekspor lainnya belum diproses; ulangi satu per satu."
                        : ""),
                  ),
                )
                .catch(() =>
                  setNotice(
                    "Hasil tidak dapat disimpan. Periksa izin folder dan ruang perangkat.",
                  ),
                )
                .finally(acknowledge);
            },
          },
        ],
        { cancelable: false },
      );
    } catch {
      acknowledge();
      setNotice(
        "Unduhan tidak valid atau melebihi 32 MB. Gunakan browser untuk berkas besar.",
      );
    }
  }
  function navigate(target: string) {
    if (target === "about:blank") return true;
    if (isStudioOrigin(target, url)) return true;
    if (target.startsWith("blob:") || target.startsWith("data:")) {
      webview.current?.injectJavaScript(
        `window.__studioExportFile && window.__studioExportFile(${JSON.stringify(target)}, 'hasil-studio.bin'); true;`,
      );
      return false;
    }
    void external(target);
    return false;
  }
  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Image
          source={require("@/assets/images/icon.png")}
          style={styles.logo}
        />
        <View style={styles.brand}>
          <Text style={styles.title}>STUDIO BANGALIMIN</Text>
          <Text style={styles.subtitle}>Ruang berkarya · Android</Text>
        </View>
        <Pressable
          accessibilityLabel="Pengaturan server"
          onPress={() => setSettings(true)}
          style={styles.settings}
        >
          <Text style={styles.settingText}>Atur</Text>
        </Pressable>
        <Pressable
          accessibilityLabel="Buka ruang offline"
          onPress={() => setOffline(true)}
          style={styles.offlineButton}
        >
          <Text style={styles.offlineButtonText}>Offline</Text>
        </Pressable>
        <Pressable
          accessibilityLabel="Buka media lokal"
          onPress={() => setMedia(true)}
          style={styles.mediaButton}
        >
          <Text style={styles.mediaButtonText}>Media</Text>
        </Pressable>
      </View>
      <View style={styles.content}>
        {ready && !error && (
          <WebView<object>
            ref={webview}
            key={key}
            source={{ uri: url }}
            style={styles.webview}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled={false}
            mixedContentMode="never"
            allowFileAccess={false}
            allowUniversalAccessFromFileURLs={false}
            originWhitelist={["*"]}
            mediaPlaybackRequiresUserAction
            allowsInlineMediaPlayback
            allowsFullscreenVideo
            setSupportMultipleWindows
            onOpenWindow={(event) => {
              const target = event.nativeEvent.targetUrl;
              if (isStudioOrigin(target, url))
                webview.current?.injectJavaScript(
                  `window.location.href=${JSON.stringify(target)}; true;`,
                );
              else void external(target);
            }}
            injectedJavaScript={buildStudioDownloadBridge(bridgeToken)}
            onMessage={receive}
            onShouldStartLoadWithRequest={(request) => navigate(request.url)}
            onNavigationStateChange={(state) => {
              setCanGoBack(state.canGoBack);
              if (!state.loading) {
                clearTimer();
                setLoading(false);
                setOnline(true);
              }
            }}
            onLoadStart={(event) => {
              clearTimer();
              setLoading(event.nativeEvent.loading);
              if (event.nativeEvent.loading)
                timer.current = setTimeout(
                  () =>
                    fail(
                      "Server belum merespons. Periksa koneksi internet atau alamat studio.",
                    ),
                  45000,
                );
            }}
            onLoadProgress={(event) => {
              if (event.nativeEvent.progress === 1) {
                clearTimer();
                setLoading(false);
              }
            }}
            onLoadEnd={() => {
              clearTimer();
              setLoading(false);
            }}
            onError={() => {
              setOnline(false);
              fail(
                "Studio tidak dapat dibuka. Anda tetap dapat memakai Ruang offline untuk draft lokal.",
              );
            }}
            onHttpError={(event) => {
              if (isStudioOrigin(event.nativeEvent.url, url)) {
                setOnline(false);
                fail(
                  `Server mengembalikan HTTP ${event.nativeEvent.statusCode}. Ruang offline tetap tersedia untuk draft lokal.`,
                );
              }
            }}
            onRenderProcessGone={() =>
              fail(
                "WebView dihentikan Android. Tutup aplikasi berat lain, lalu coba kembali.",
              )
            }
            onContentProcessDidTerminate={() =>
              fail("Halaman dihentikan perangkat. Coba kembali.")
            }
          />
        )}
        {(loading || !ready) && !error && (
          <View pointerEvents="none" style={styles.loading}>
            <ActivityIndicator color="#68dcff" />
            <Text style={styles.loadingText}>Menghubungkan studio…</Text>
          </View>
        )}
        {!!error && (
          <View style={styles.errorPanel}>
            <Text style={styles.errorTitle}>Koneksi belum tersedia</Text>
            <Text style={styles.errorText}>{error}</Text>
            <Text style={styles.url}>{url}</Text>
            <Pressable onPress={reload} style={styles.retry}>
              <Text style={styles.buttonText}>Coba kembali</Text>
            </Pressable>
            <Pressable
              onPress={() => setSettings(true)}
              style={styles.secondary}
            >
              <Text style={styles.link}>Periksa alamat server</Text>
            </Pressable>
            <Pressable onPress={() => setOffline(true)} style={styles.offlineAction}>
              <Text style={styles.buttonText}>Buka ruang offline</Text>
            </Pressable>
            <Pressable onPress={() => setMedia(true)} style={styles.mediaAction}>
              <Text style={styles.buttonText}>Buka media lokal</Text>
            </Pressable>
          </View>
        )}
      </View>
      {!!notice && (
        <Pressable
          onPress={() => setNotice("")}
          accessibilityLabel="Tutup pemberitahuan"
          style={styles.notice}
        >
          <Text style={styles.noticeText}>{notice}</Text>
          <Text style={styles.link}>Tutup</Text>
        </Pressable>
      )}
      <View style={styles.footer}>
        <Pressable
          disabled={!canGoBack || !!error}
          onPress={() => webview.current?.goBack()}
          style={styles.footerButton}
        >
          <Text
            style={[styles.link, (!canGoBack || !!error) && styles.disabled]}
          >
            Kembali
          </Text>
        </Pressable>
        <Text style={styles.status}>
          {error || online === false
            ? "Offline lokal"
            : loading
              ? "Menghubungkan…"
              : "Online HTTPS"}
        </Text>
        <Pressable
          onPress={() => void external(url)}
          style={styles.footerButton}
        >
          <Text style={styles.link}>Browser</Text>
        </Pressable>
      </View>
      {settings && (
        <StudioSettings
          visible
          url={url}
          onClose={() => setSettings(false)}
          onSave={configure}
        />
      )}
      <StudioOffline visible={offline} onClose={() => setOffline(false)} />
      <StudioMedia visible={media} onClose={() => setMedia(false)} />
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#070719" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#282841",
  },
  logo: { width: 38, height: 38 },
  brand: { flex: 1 },
  title: {
    color: "white",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  subtitle: { color: "#9292ae", fontSize: 11, marginTop: 3 },
  settings: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 9,
    backgroundColor: "#25253f",
  },
  settingText: { color: "#e7dfff", fontWeight: "600", fontSize: 13 },
  offlineButton: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 9,
    backgroundColor: "#143b45",
  },
  offlineButtonText: { color: "#9deaff", fontWeight: "700", fontSize: 12 },
  mediaButton: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 9,
    backgroundColor: "#3c2d18",
  },
  mediaButtonText: { color: "#ffd28a", fontWeight: "700", fontSize: 12 },
  content: { flex: 1 },
  webview: { flex: 1, backgroundColor: "#070719" },
  loading: {
    position: "absolute",
    top: 16,
    alignSelf: "center",
    backgroundColor: "#17172deb",
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 16,
    flexDirection: "row",
    gap: 10,
  },
  loadingText: { color: "#ddd", fontSize: 12 },
  errorPanel: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 28,
  },
  errorTitle: {
    color: "#fff",
    fontSize: 23,
    fontWeight: "700",
    marginBottom: 12,
  },
  errorText: {
    color: "#b9b9d0",
    textAlign: "center",
    lineHeight: 23,
    fontSize: 15,
  },
  url: { color: "#8b8ba6", textAlign: "center", fontSize: 12, marginTop: 20 },
  retry: {
    marginTop: 24,
    backgroundColor: "#743cff",
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 12,
  },
  buttonText: { color: "#fff", fontWeight: "700" },
  secondary: { padding: 16 },
  offlineAction: {
    marginTop: 4,
    backgroundColor: "#143b45",
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderRadius: 12,
  },
  mediaAction: {
    marginTop: 4,
    backgroundColor: "#3c2d18",
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderRadius: 12,
  },
  link: { color: "#75e1ff", fontSize: 13 },
  notice: {
    padding: 12,
    backgroundColor: "#252541",
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
  },
  noticeText: { color: "#ddd", fontSize: 12, flex: 1, lineHeight: 18 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "#282841",
    justifyContent: "space-between",
  },
  footerButton: { paddingVertical: 14, paddingHorizontal: 20 },
  status: { color: "#81819f", fontSize: 11 },
  disabled: { color: "#4f4f6a" },
});
