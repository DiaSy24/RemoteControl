# RemoteControl

Yüksek performanslı, ultra düşük gecikmeli uzaktan masaüstü kontrolü ve yerel ağ (LAN) oyun akışı uygulaması.

## Özellikler

- **60 / 90 / 120 FPS & Düşük Gecikmeli Akış**: Dinamik kare hızı, `2–60 Mbps` bit hızı profili, donanım kodek önceliklendirme (H.264 / HEVC / AV1 / VP9) ve `playoutDelayHint = 0` ile minimum oynatma tamponu.
- **Hibrit Bağlantı (LAN Doğrudan + İnternet)**:
  - Aynı ağda gömülü LAN HTTP + WebSocket sunucusu ve UDP otomatik keşif ile sıfır bulut, `<1 ms` sinyalizasyon.
  - Dış ağ erişimi için opsiyonel Cloudflare Workers + Durable Objects sinyalizasyon sunucusu (`packages/signal`).
- **Oyun Modu & Girdi Motoru**:
  - Pointer Lock göreceli fare (`MouseMoveRelative`), yan fare tuşları (Mouse4/Mouse5), ikili (binary) düşük gecikmeli girdi protokolü.
  - Gamepad API desteği (ViGEmBus sanal Xbox 360 veya Klavye+Fare köprüsü) ve mobil oyun arayüzü.
- **Sistem Özellikleri**:
  - Sistem sesi aktarımı (Opus stereo + isteğe bağlı yerel ses kapatma).
  - Gizlilik Karartması (Blackout) + yerel girdi kilidi + PIN ile açma.
  - İki yönlü pano senkronizasyonu, Wake-on-LAN (WoL), çoklu monitör seçimi, canlı Performans HUD'u.
  - **GitHub Otomatik Güncelleme**: Yeni sürümler uygulama içinden arka planda indirilir ve tek tıkla kurulur.

## Paket Yapısı

- `packages/shared` — Ortak WebRTC/SDP, akış profili, ikili girdi protokolü ve tuş eşleme kütüphanesi.
- `packages/host` — Windows Electron Host + PC-to-PC Viewer uygulaması.
- `packages/web` — Mobil ve tarayıcı istemcisi (PWA).
- `packages/signal` — Dış ağ (WAN) için opsiyonel Cloudflare Worker sinyalizasyon sunucusu.

## Geliştirme

```bash
npm install
npm run typecheck
npm run test
npm run build:all
npm run dev:host
```

## Tek Tıkla Yeni Sürüm Yayınlama

Kök dizindeki `Guncelle-ve-Yayinla.bat` dosyasına çift tıklayarak (veya `npm run release -- patch` komutuyla) değişiklikleri commit edebilir, Windows kurulum dosyasını derleyip GitHub Releases üzerinde yayınlayabilirsiniz. Kurulu uygulamalar güncellemeyi otomatik olarak algılar.
