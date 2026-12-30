import { icon } from "../../../../shared/src/ui.js";
import { renderSVG } from "uqr";
import {
  DEFAULT_STREAM_CONFIG,
  STREAM_CODEC_OPTIONS,
  STREAM_FPS_OPTIONS,
  STREAM_SCALE_OPTIONS,
  formatTransportLabel,
  getTransportTone,
  normalizeDeviceId,
  type StreamCodec,
  type StreamContentMode,
  type StreamFps,
  type StreamPreset,
  type StreamScale,
} from "@remotecontrol/shared";
import type { DashboardSnapshot } from "../../preload/index.js";

type TabId = "overview" | "remote" | "stream" | "system";

const appRoot = document.getElementById("app")!;
let currentTab: TabId = "overview";
let qrMode: "lan" | "wan" = "lan";
let qrModeInitialized = false;
let snapshot: DashboardSnapshot | null = null;
let toastText = "";
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showToast(msg: string): void {
  toastText = msg;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastText = "";
    render();
  }, 2600);
}

function createMockSnapshot(): DashboardSnapshot {
  return {
    deviceId: "RC7X-94KP",
    hostName: "GAMING-RIG-PC",
    initialPasswordHint: "K8M2PQ",
    lanEnabled: true,
    lanDiscoveryEnabled: true,
    lanRunning: true,
    lanError: "",
    lanPort: 48210,
    lanAddresses: ["192.168.1.42"],
    lanUrl: "http://192.168.1.42:48210",
    wanEnabled: true,
    wanConfigured: true,
    wanStatus: "online",
    wanUrl: "https://example.invalid/?deviceId=RC7X-94KP",
    screens: [
      { id: "1", name: "ROG PG279Q (Birincil)", width: 2560, height: 1440, primary: true, refreshRate: 144 },
      { id: "2", name: "Dell U2720Q", width: 1920, height: 1080, primary: false, refreshRate: 60 },
    ],
    activeScreenId: "1",
    stream: { ...DEFAULT_STREAM_CONFIG, fps: 60, contentMode: "gaming", preset: "auto" },
    capabilities: {
      elevated: true,
      gamepadBackend: "vigem",
      gamepadKeyProfile: "racing-arrows",
      vigemAvailable: true,
      gamepadTargetPlugged: true,
      gamepadLastError: 0,
      clipboardSync: true,
      blackoutSupported: true,
      lanDirect: true,
      hostName: "GAMING-RIG-PC",
      lanAddress: "192.168.1.42",
      lanPort: 48210,
    },
    blackout: { active: false, mode: "overlay", inputLocked: false, hasPin: true, vddAvailable: false },
    clipboardSync: true,
    autostart: true,
    startMinimized: false,
    runAsAdmin: false,
    alwaysPlugXboxController: true,
    gamepadDiagnostics: {
      vigemAvailable: true,
      targetPlugged: true,
      serialNo: 1,
      lastError: 0,
      reportsSubmitted: 0,
      reportsFailed: 0,
      lastInputAt: 0,
      alwaysPlugVigem: true,
      backend: "vigem",
    },
    connectedClients: [
      { peerId: "lan-demo-1", label: "Pixel 9 Pro (LAN)", lanDirect: true, transport: "lan-direct", connectedAt: Date.now() - 45000 },
    ],
    discoveredHosts: [
      {
        deviceId: "AB3D-77MN",
        hostName: "SALON-HTPC",
        address: "192.168.1.58",
        lanPort: 48210,
        screensCount: 1,
        maxRefreshRate: 120,
        mac: "AA:BB:CC:11:22:33",
        lastSeen: Date.now(),
      },
    ],
    savedDevices: [],
    macAddress: "D8:5E:D3:4A:19:0C",
    appVersion: "1.0.0",
    autoCheckUpdates: true,
    updateState: { status: "up-to-date", checkedAt: Date.now() },
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderQrSvg(text: string): string {
  if (!text) return `<div class="muted" style="text-align:center;color:var(--muted)">URL yok</div>`;
  return renderSVG(text, { ecc: "M", border: 1 });
}

let revealPassword = false;

function renderOverview(s: DashboardSnapshot): string {
  const url = qrMode === "lan" ? s.lanUrl : s.wanUrl;
  const pass = s.initialPasswordHint;
  const wanLabel =
    s.wanStatus === "online"
      ? "İnternet hazır"
      : s.wanEnabled && s.wanConfigured
        ? "Bağlanıyor…"
        : "İnternet kapalı";
  return `
    <div class="header-bar">
      <h1>${escapeHtml(s.hostName)}</h1>
      <span class="badge">${s.screens.length} ekran · ${s.stream.fps} FPS</span>
    </div>
    ${s.lanError ? `<div class="error">Yerel ağ başlatılamadı. ${escapeHtml(s.lanError)}</div>` : ""}
    <section class="card access">
      <div class="credentials">
        <h2>Bu bilgisayara bağlan</h2>
        <div class="field"><label>Cihaz kodu</label>
          <div class="between"><strong class="secret">${escapeHtml(s.deviceId)}</strong>
            <button id="btn-copy-code" title="Kodu kopyala">${icon("copy")}</button></div>
        </div>
        <div class="field"><label>Erişim şifresi</label>
          ${pass ? `<div class="row"><strong class="secret">${revealPassword ? escapeHtml(pass) : "••••••"}</strong>
            <button id="reveal" title="${revealPassword ? "Şifreyi gizle" : "Şifreyi göster"}">${icon("eye")}</button>
            <button id="btn-copy-pass" title="Şifreyi kopyala">${icon("copy")}</button></div>`
            : "Özel şifre kullanılıyor"}
        </div>
        <button data-nav="system">Şifreyi değiştir</button>
      </div>
      <div class="qr-wrap">
        <div class="seg">
          <button data-qr-mode="lan" class="${qrMode === "lan" ? "active" : ""}">Yerel ağ</button>
          <button data-qr-mode="wan" class="${qrMode === "wan" ? "active" : ""}">İnternet</button>
        </div>
        ${
          url
            ? `<div class="qr-box">${renderQrSvg(url)}</div>
               ${
                 qrMode === "lan"
                   ? `<button class="address" title="Yerel ağ adresini kopyala" id="btn-copy-url">${escapeHtml(url)} ${icon("copy")}</button>
                      <div class="muted" style="text-align:center;font-size:12px">Aynı Wi-Fi'de doğrudan bağlanır · Cloudflare kullanmaz</div>`
                   : `<button class="address" title="İnternet bağlantısını kopyala" id="btn-copy-url">İnternet bağlantısını kopyala ${icon("copy")}</button>
                      <div class="muted" style="text-align:center;font-size:12px">${escapeHtml(wanLabel)} · Doğrudan P2P öncelikli, gerekirse Cloudflare Relay</div>`
               }`
            : qrMode === "wan" && !s.wanEnabled
              ? `<div class="muted" style="text-align:center">İnternet üzerinden uzaktan erişim kapalı (Sadece Yerel Ağ modu).</div>
                 <button class="btn primary sm" id="btn-enable-wan-quick">İnternet erişimini aç</button>`
              : `<div class="muted" style="text-align:center">Yerel ağ sunucusu kapalı.</div>
                 <button data-nav="system">Ağ ayarlarını aç</button>`
        }
      </div>
    </section>

    <div class="net-split">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Yerel Ağ (LAN)</h2>
          <span class="badge ${s.lanRunning ? "green" : ""}">${s.lanRunning ? "Aktif · 0 Bulut" : "Kapalı"}</span>
        </div>
        <div class="muted">
          ${
            s.lanRunning
              ? `<span class="mono">${escapeHtml(s.lanUrl)}</span> · Aynı ağdaki cihazlar otomatik algılanır ve doğrudan bağlanır.`
              : "Yerel ağ sunucusu devre dışı. Ayarlardan açabilirsiniz."
          }
        </div>
      </div>
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">İnternet (Cloudflare)</h2>
          <span class="badge ${s.wanStatus === "online" ? "cyan" : s.wanEnabled && s.wanConfigured ? "amber" : ""}">${escapeHtml(wanLabel)}</span>
        </div>
        <div class="muted">
          ${
            s.wanEnabled
              ? "Beklemede sıfır kota (Hibernation). Önce doğrudan P2P denenir; Cloudflare Relay yalnızca gerektiğinde açılır."
              : "Kapalı — yalnızca yerel ağ bağlantıları kabul edilir."
          }
        </div>
      </div>
    </div>

    <div>
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Bağlı cihazlar (${s.connectedClients.length})</h2>
          ${
            s.connectedClients.length > 1
              ? `<button class="btn danger sm" id="btn-disconnect-all">Tümünü kes</button>`
              : ""
          }
        </div>
        ${
          s.connectedClients.length === 0
            ? `<div class="muted">Henüz bağlı cihaz yok. Aynı Wi-Fi'de Yerel Ağ QR kodunu tarayarak sıfır bulutla bağlanabilirsiniz.</div>`
            : `<div class="list">
                ${s.connectedClients
                  .map(
                    (c) => `
                  <div class="list-item">
                    <div>
                      <div class="row">
                        <strong style="font-weight:600">${escapeHtml(c.label)}</strong>
                        <span class="badge ${getTransportTone(c.transport)}">${escapeHtml(formatTransportLabel(c.transport))}</span>
                      </div>
                    </div>
                    <button class="btn danger sm" data-disconnect="${escapeHtml(c.peerId)}">Kes</button>
                  </div>`,
                  )
                  .join("")}
              </div>`
        }
      </div>


    </div>
  `;
}

function renderRemote(s: DashboardSnapshot): string {
  return `
    <div class="header-bar">
      <div>
        <h1>Bilgisayarlar</h1>

      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Yerel Ağda Bulunanlar (${s.discoveredHosts.length})</h2>
        <span class="badge green">Doğrudan · 0 Bulut</span>
      </div>
      ${
        s.discoveredHosts.length === 0
          ? `<div class="muted">Aynı ağda RemoteControl çalıştıran bilgisayar bulunamadı.</div>`
          : `<div class="list">
              ${s.discoveredHosts
                .map(
                  (h) => `
                <div class="list-item">
                  <div>
                    <div class="row">
                      <strong>${escapeHtml(h.hostName)}</strong>
                      <span class="badge green">Yerel Ağ</span>
                      <span class="badge cyan">${h.maxRefreshRate} Hz</span>
                    </div>
                    <div class="muted mono">${escapeHtml(h.address)}:${h.lanPort} • ${escapeHtml(h.deviceId)}</div>
                  </div>
                  <div class="row">
                    ${h.mac ? `<button class="btn sm" data-wake="${escapeHtml(h.mac)}">Uyandır (WoL)</button>` : ""}
                    <button class="btn primary sm" data-connect-lan="${escapeHtml(h.address)}" data-connect-port="${h.lanPort}" data-connect-name="${escapeHtml(h.hostName)}" data-connect-id="${escapeHtml(h.deviceId)}">Bağlan</button>
                  </div>
                </div>`,
                )
                .join("")}
            </div>`
      }
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Cihaz Kodu / İnternet ile Bağlan</h2>
          <span class="badge cyan">Oto Yerel Ağ + Yedek</span>
        </div>
        <p class="muted" style="margin:0">Aynı yerel ağdaysa otomatik algılayıp sıfır bulutla bağlanır; dış ağda önce doğrudan P2P dener, yalnızca gerektiğinde Cloudflare Relay kullanır.</p>
        <div class="row">
          <div class="field" style="flex:1">
            <label>Cihaz Kodu</label>
            <input type="text" id="manual-code" placeholder="RC7X-94KP" autocomplete="off" spellcheck="false" style="text-transform:uppercase" />
          </div>
          <div class="field" style="flex:1">
            <label>Bilgisayar Adı (isteğe bağlı)</label>
            <input type="text" id="manual-name" placeholder="Örn. Masaüstü PC" />
          </div>
        </div>
        <div class="row">
          <button class="btn primary" id="btn-manual-connect">Bağlan</button>
          <button class="btn" id="btn-manual-save">Kaydet</button>
        </div>
        <details>
          <summary style="cursor:pointer;font-size:13px;color:var(--muted)">Bağlantı yolu, Yerel IP ve Wake-on-LAN seçenekleri</summary>
          <div class="fields">
            <div class="field">
              <label>Bağlantı Tercihi</label>
              <select id="manual-mode">
                <option value="auto" selected>Otomatik (Önce Yerel Ağ, sonra Doğrudan P2P / Cloudflare)</option>
                <option value="lan">Yalnızca Yerel Ağ (Cloudflare kullanma)</option>
                <option value="wan">İnternet (Doğrudan P2P / Cloudflare)</option>
              </select>
            </div>
            <div class="row">
              <div class="field" style="flex:2">
                <label>Yerel IP adresi</label>
                <input type="text" id="manual-ip" placeholder="192.168.1.42" />
              </div>
              <div class="field" style="flex:1">
                <label>Port</label>
                <input type="number" id="manual-port" value="48210" />
              </div>
            </div>
            <div class="field">
              <label>MAC adresi (WoL için isteğe bağlı)</label>
              <input type="text" id="manual-mac" placeholder="AA:BB:CC:DD:EE:FF" />
            </div>
          </div>
        </details>
      </div>

      <div class="card">
        <h2 class="card-title">Kayıtlı bilgisayarlar (${s.savedDevices.length})</h2>
        ${
          s.savedDevices.length === 0
            ? `<div class="muted">Henüz kayıtlı bilgisayar yok.</div>`
            : `<div class="list">
                ${s.savedDevices
                  .map(
                    (d) => `
                  <div class="list-item">
                    <div>
                      <div class="row">
                        <strong>${escapeHtml(d.name)}</strong>
                        ${d.lanAddress ? `<span class="badge green">LAN kayıtlı</span>` : ""}
                        ${d.deviceId ? `<span class="badge cyan">İnternet yedekli</span>` : ""}
                      </div>
                      <div class="muted mono">${escapeHtml(
                        [d.deviceId, d.lanAddress ? `${d.lanAddress}:${d.lanPort ?? 48210}` : ""]
                          .filter(Boolean)
                          .join(" • "),
                      )}</div>
                    </div>
                    <div class="row">
                      ${d.mac ? `<button class="btn sm" data-wake="${escapeHtml(d.mac)}">WoL</button>` : ""}
                      <button class="btn primary sm" data-connect-saved="${escapeHtml(d.id)}">Bağlan</button>
                      <button class="btn danger sm" data-remove-saved="${escapeHtml(d.id)}">Sil</button>
                    </div>
                  </div>`,
                  )
                  .join("")}
              </div>`
        }
      </div>
    </div>
  `;
}

function renderStream(s: DashboardSnapshot): string {
  const st = s.stream;
  return `
    <div class="header-bar">
      <div>
        <h1>Yayın</h1>

      </div>
    </div>

    <div class="card">
      <h2>Yayın profili</h2>
      <div class="seg profiles">
        <button data-mode="gaming" class="${st.contentMode === "gaming" ? "active" : ""}">${icon("pad")} Oyun</button>
        <button data-mode="balanced" class="${st.contentMode === "balanced" ? "active" : ""}">${icon("stream")} Dengeli</button>
        <button data-mode="desktop" class="${st.contentMode === "desktop" ? "active" : ""}">${icon("screen")} Masaüstü</button>
      </div>
      <p class="muted">${st.contentMode === "gaming" ? "Hareketli sahnelerde kare hızını korur." : st.contentMode === "desktop" ? "Yazı ve ince çizgilerin netliğini korur." : "Akıcılık ile görüntü netliğini dengeler."}</p>
        <div class="field">
          <label>Hedef Kare Hızı (FPS)</label>
          <div class="seg">
            ${STREAM_FPS_OPTIONS.map(
              (f) => `<button data-fps="${f}" class="${st.fps === f ? "active" : ""}">${f} FPS</button>`,
            ).join("")}
          </div>
        </div>
        <div class="field">
          <label>Yayınlanacak Ekran</label>
          <select id="sel-screen">
            ${s.screens
              .map(
                (sc) =>
                  `<option value="${escapeHtml(sc.id)}" ${sc.id === s.activeScreenId ? "selected" : ""}>${escapeHtml(sc.name)} — ${sc.width}×${sc.height} @ ${sc.refreshRate} Hz</option>`,
              )
              .join("")}
          </select>
        </div>
      </div>

    <details class="card"><summary>Gelişmiş görüntü ayarları</summary>
      <div class="fields">
        <div class="field">
          <label>Kalite Profili</label>
          <div class="seg">
            ${(["auto", "medium", "high", "ultra", "custom"] as StreamPreset[])
              .map(
                (p) =>
                  `<button data-preset="${p}" class="${st.preset === p ? "active" : ""}">${
                    p === "auto"
                      ? "Oto"
                      : p === "medium"
                        ? "Orta"
                        : p === "high"
                          ? "Yüksek"
                          : p === "ultra"
                            ? "Ultra"
                            : "Özel"
                  }</button>`,
              )
              .join("")}
          </div>
        </div>
        <div class="field">
          <label>Özel Maksimum Bit Hızı: <strong class="mono">${st.maxBitrateMbps} Mbps</strong></label>
          <input type="range" id="range-bitrate" min="2" max="60" step="1" value="${st.maxBitrateMbps}" />
        </div>
        <div class="row">
          <div class="field" style="flex:1">
            <label>Video Kodek</label>
            <select id="sel-codec">
              ${STREAM_CODEC_OPTIONS.map(
                (c) =>
                  `<option value="${c}" ${st.codec === c ? "selected" : ""}>${
                    c === "auto" ? "Otomatik (HW H.264 Öncelikli)" : c.toUpperCase()
                  }</option>`,
              ).join("")}
            </select>
          </div>
          <div class="field" style="flex:1">
            <label>Çözünürlük Ölçeği</label>
            <select id="sel-scale">
              ${STREAM_SCALE_OPTIONS.map(
                (sc) =>
                  `<option value="${sc}" ${st.scale === sc ? "selected" : ""}>${
                    sc === "native" ? "Doğal (1:1)" : sc
                  }</option>`,
              ).join("")}
            </select>
          </div>
        </div>
      </div>
    </details>
      <div class="card">
        <h2 class="card-title">Ses ve gecikme</h2>
        <div class="switch-row">
          <div>
            <div>Sistem Sesini Aktar (Opus Stereo)</div>
            <div class="muted">Bilgisayarın sesini bağlı cihaza iletir.</div>
          </div>
          <input type="checkbox" id="chk-audio" ${st.audio ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Yayın Sırasında Bilgisayarın Kendi Sesini Kapat</div>
            <div class="muted">Ses yalnızca uzak cihazda çalar</div>
          </div>
          <input type="checkbox" id="chk-mute-local" ${st.muteLocalAudio ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Düşük gecikme</div>
            <div class="muted">Görüntü arabelleğini küçültür.</div>
          </div>
          <input type="checkbox" id="chk-low-latency" ${st.lowLatencyPlayout ? "checked" : ""} />
        </div>
      </div>


  `;
}

function renderUpdateCard(s: DashboardSnapshot): string {
  const u = s.updateState;
  const badgeMap: Record<typeof u.status, [string, string]> = {
    disabled: ["", "Geliştirme"],
    idle: ["", "Denetlenmedi"],
    checking: ["cyan", "Denetleniyor…"],
    "up-to-date": ["green", "Güncel"],
    downloading: ["amber", `İndiriliyor %${u.status === "downloading" ? u.percent : 0}`],
    downloaded: ["green", `v${u.status === "downloaded" ? u.version : ""} Hazır`],
    error: ["amber", "Hata"],
  };
  const [badgeClass, badgeLabel] = badgeMap[u.status];
  const checkDisabled =
    u.status === "disabled" ||
    u.status === "checking" ||
    u.status === "downloading" ||
    u.status === "downloaded";

  let detail = "";
  if (u.status === "disabled") detail = u.reason;
  else if (u.status === "up-to-date") detail = "En güncel RemoteControl sürümünü kullanıyorsunuz.";
  else if (u.status === "error") detail = u.message;
  else if (u.status === "downloading") {
    const mb = (b: number) => `${(b / (1024 * 1024)).toFixed(1)} MB`;
    detail = u.total
      ? `v${u.version} arka planda indiriliyor: ${mb(u.transferred ?? 0)} / ${mb(u.total)}${u.bytesPerSecond ? ` (${mb(u.bytesPerSecond)}/sn)` : ""}`
      : `v${u.version} hazırlanıyor…`;
  } else if (u.status === "downloaded") {
    detail = `v${u.version} indirildi ve kuruluma hazır.`;
  }

  return `
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Güncellemeler</h2>
        <div class="row">
          <span class="badge mono">v${escapeHtml(s.appVersion)}</span>
          <span class="badge ${badgeClass}">${escapeHtml(badgeLabel)}</span>
        </div>
      </div>
      ${detail ? `<div class="muted">${escapeHtml(detail)}</div>` : ""}
      ${
        u.status === "downloading"
          ? `<div style="height:6px;background:rgba(148,163,184,.2);border-radius:999px;overflow:hidden">
               <div style="height:100%;width:${u.percent}%;background:#38bdf8;transition:width .2s"></div>
             </div>`
          : ""
      }
      ${
        u.status === "downloaded"
          ? `<div style="background:rgba(34,197,94,.08);border:1px solid rgba(34,197,94,.25);padding:10px 12px;border-radius:9px;white-space:pre-wrap;font-size:12.5px;color:var(--ink)">${escapeHtml(u.notes || "Yeni sürüm kurulum için hazır.")}</div>`
          : ""
      }
      <div class="switch-row">
        <div>
          <div>Otomatik Güncelleme Denetimi</div>
          <div class="muted">GitHub Releases üzerinden yeni sürümleri otomatik indirir</div>
        </div>
        <input type="checkbox" id="chk-auto-update" ${s.autoCheckUpdates ? "checked" : ""} />
      </div>
      <div class="row">
        <button class="btn" id="btn-check-updates" ${checkDisabled ? "disabled" : ""}>Şimdi Denetle</button>
        ${
          u.status === "downloaded"
            ? `<button class="btn primary" id="btn-install-update">v${escapeHtml(u.version)} Kur ve Yeniden Başlat</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderSystem(s: DashboardSnapshot): string {
  return `
    <h1>Ayarlar</h1>
    <div class="card">
      <h2>Güvenlik</h2>
      <label for="input-new-pass">Erişim şifresi</label>
        <div class="row">
          <input type="password" id="input-new-pass" placeholder="Yeni şifre (en az 4 karakter)" style="flex:1" />
          <button class="btn primary" id="btn-save-pass">Şifreyi Güncelle</button>
        </div>
    </div>
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Yerel Ağ (LAN)</h2>
          <span class="badge ${s.lanRunning ? "green" : ""}">${s.lanRunning ? "Aktif · 0 Bulut" : "Kapalı"}</span>
        </div>
        ${s.lanError ? `<p class="error">${escapeHtml(s.lanError)}</p>` : ""}
        <div class="switch-row">
          <div>
            <div>Yerel Ağ Sunucusu (Doğrudan Bağlantı)</div>
            <div class="muted">Aynı Wi-Fi veya Ethernet'teki cihazlarla Cloudflare kullanmadan &lt;1 ms doğrudan bağlantı kurar.</div>
          </div>
          <input type="checkbox" id="chk-lan-enabled" ${s.lanEnabled ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Otomatik Yerel Ağ Keşfi (UDP)</div>
            <div class="muted">Aynı ağdaki RemoteControl bilgisayarlarını otomatik algılar ve doğrudan bağlar.</div>
          </div>
          <input type="checkbox" id="chk-lan-discovery" ${s.lanDiscoveryEnabled ? "checked" : ""} ${s.lanEnabled ? "" : "disabled"} />
        </div>
        <div class="row">
          <div class="field" style="flex:1">
            <label>Yerel ağ portu</label>
            <input type="number" id="input-lan-port" value="${s.lanPort}" />
          </div>
          <button class="btn" id="btn-save-lan" style="margin-top:18px">Portu kaydet</button>
          <button class="btn" id="btn-firewall" style="margin-top:18px">Güvenlik Duvarı İzni</button>
        </div>
        ${
          s.lanAddresses.length > 0
            ? `<div class="muted">Aktif yerel IP adresleri: <span class="mono">${escapeHtml(s.lanAddresses.join(", "))}</span></div>`
            : ""
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">İnternet Erişimi (Cloudflare)</h2>
          <span class="badge ${s.wanStatus === "online" ? "cyan" : s.wanEnabled && s.wanConfigured ? "amber" : ""}">${
            s.wanStatus === "online"
              ? "Hazır · Beklemede"
              : s.wanEnabled && s.wanConfigured
                ? "Bağlanıyor…"
                : "Kapalı (Sadece LAN)"
          }</span>
        </div>
        <div class="switch-row">
          <div>
            <div>İnternet Üzerinden Uzaktan Erişim</div>
            <div class="muted">Kapatırsanız uygulama yalnızca yerel ağda çalışır. Açıkken beklemede sıfır kota (Hibernation) kullanılır; doğrudan bağlantı (LAN/P2P) varsa Cloudflare Relay kullanılmaz.</div>
          </div>
          <input type="checkbox" id="chk-wan-enabled" ${s.wanEnabled ? "checked" : ""} />
        </div>
      </div>
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Gizlilik ekranı</h2>
          <span class="badge ${s.blackout.active ? "amber" : ""}">${s.blackout.active ? "Aktif" : "Kapalı"}</span>
        </div>
        <p class="muted" style="margin:0">
          Bu bilgisayarın ekranlarını karartır, klavye ve fareyi kilitler. Uzaktan kontrol devam eder.
        </p>
        <div class="row">
          <input type="password" id="input-blackout-pin" placeholder="Kilit açma PIN'i (en az 4 rakam)" style="flex:1" />
          <button class="btn" id="btn-save-pin">PIN Kaydet</button>
        </div>
        <div class="row">
          <button class="btn ${s.blackout.active ? "danger" : "primary"}" id="btn-toggle-blackout">
            ${s.blackout.active ? "Karartmayı Kapat" : "Karartmayı Başlat"}
          </button>
          <span class="muted">Yerel kilit açma kısayolu: <strong class="mono">Ctrl+Alt+B</strong></span>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">Windows ve başlangıç</h2>
        <div class="switch-row">
          <div>
            <div>İki Yönlü Pano Senkronizasyonu</div>
            <div class="muted">Metinleri bağlı cihazlar arasında paylaşır.</div>
          </div>
          <input type="checkbox" id="chk-clipboard" ${s.clipboardSync ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Windows ile Otomatik Başlat</div>
            <div class="muted">Sistem tepsisinde arka planda hazır bekler</div>
          </div>
          <input type="checkbox" id="chk-autostart" ${s.autostart ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <span>Sanal Xbox 360 Kolu (ViGEmBus)</span>
              ${
                s.capabilities.vigemAvailable
                  ? `<span class="badge green">ViGEmBus Aktif</span>`
                  : `<span class="badge">Sürücü Yok</span>`
              }
              ${
                s.capabilities.vigemAvailable
                  ? s.capabilities.gamepadTargetPlugged
                    ? `<span class="badge green">Xbox 360 Kolu Takılı</span>`
                    : s.capabilities.gamepadLastError
                      ? `<span class="badge amber">Hata: ${s.capabilities.gamepadLastError}</span>`
                      : `<span class="badge amber">Takılı Değil</span>`
                  : ""
              }
            </div>
            <div class="muted">${
              s.capabilities.vigemAvailable
                ? s.capabilities.gamepadTargetPlugged
                  ? "Sanal Xbox 360 kolu Windows'ta hazır — NFS Most Wanted 2005 gibi DirectInput oyunları açılışta kolu doğrudan görür."
                  : s.capabilities.gamepadLastError
                    ? `ViGEmBus bağlı ancak sanal kol takılamadı (Win32 hata ${s.capabilities.gamepadLastError}). Kolu Yenile'ye basın veya sürücüyü yeniden kurun.`
                    : "ViGEmBus hazır ancak sanal kol şu an takılı değil. DirectInput oyunları için aşağıdaki başlangıç seçeneğini açık tutun."
                : "Kurulu değil — telefon kolu şu an klavye/fare (Ok Tuşları / WASD) modunda çalışır. Gerçek analog Xbox 360 kolu için tek tıkla kurun."
            }</div>
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            ${
              s.capabilities.vigemAvailable
                ? `<button class="btn sm" id="btn-reconnect-vigem">Kolu Yenile</button>
                   <button class="btn sm" id="btn-open-joy-cpl">Windows Kol Testi (joy.cpl)</button>`
                : `<button class="btn primary sm" id="btn-install-vigem">ViGEmBus Kur</button>
                   <button class="btn sm" id="btn-reconnect-vigem">Yenile</button>`
            }
          </div>
        </div>
        ${
          s.capabilities.vigemAvailable
            ? `<div class="switch-row">
                <div>
                  <div>Başlangıçta Sanal Kolu Hazır Tut (NFS MW gibi DirectInput oyunları için)</div>
                  <div class="muted">RemoteControl açılır açılmaz sanal Xbox 360 kolunu takılı tutar; oyun açılmadan önce kol Windows'ta hazır olur.</div>
                </div>
                <input type="checkbox" id="chk-always-plug-xbox" ${s.alwaysPlugXboxController ? "checked" : ""} />
              </div>`
            : ""
        }
        <div class="switch-row">
          <div>
            <div class="row" style="gap:8px">
              <span>Yönetici Yetkisiyle Başlat</span>
              ${s.capabilities.elevated ? `<span class="badge green">Yönetici Aktif</span>` : ""}
            </div>
            <div class="muted">${
              s.capabilities.elevated
                ? "Yönetici olarak çalışıyor — UAC ve yönetici pencereleri kontrol edilebilir."
                : "İşaretlendiğinde uygulama yönetici yetkisiyle yeniden başlatılır (UAC ve yönetici pencereleri için)."
            }</div>
          </div>
          <input type="checkbox" id="chk-run-as-admin" ${s.runAsAdmin ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Bu Bilgisayarın MAC Adresi (WoL)</div>
            <div class="muted mono">${escapeHtml(s.macAddress ?? "Bulunamadı")}</div>
          </div>
          <span class="badge">Acil Tuş Bırak: Ctrl+Alt+Shift+Backspace</span>
        </div>
      </div>


    ${renderUpdateCard(s)}
  `;
}

function render(): void {
  if (!snapshot) return;
  const s = snapshot;
  const content =
    currentTab === "overview"
      ? renderOverview(s)
      : currentTab === "remote"
        ? renderRemote(s)
        : currentTab === "stream"
          ? renderStream(s)
          : renderSystem(s);

  const old = appRoot.querySelector("main");
  const scroll = old?.scrollTop ?? 0;
  const focused = document.activeElement;
  const fields = old?.querySelectorAll<HTMLInputElement>("input:not([type=range],[type=checkbox])");
  const selection = focused instanceof HTMLInputElement && focused.selectionStart !== null
    ? [focused.selectionStart, focused.selectionEnd!] as const : null;
  const expanded = old?.querySelector("details[open]");
  appRoot.innerHTML = `
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">${icon("devices")}</div>
        <div>
          <div class="brand-title">RemoteControl</div>

        </div>
      </div>
      <nav class="nav">
        <button class="nav-btn ${currentTab === "overview" ? "active" : ""}" data-nav="overview">
          ${icon("screen")} Ana ekran
          ${s.connectedClients.length > 0 ? `<span class="badge green">${s.connectedClients.length}</span>` : ""}
        </button>
        <button class="nav-btn ${currentTab === "remote" ? "active" : ""}" data-nav="remote">
          ${icon("devices")} Bilgisayarlar
          ${s.discoveredHosts.length > 0 ? `<span class="badge cyan">${s.discoveredHosts.length}</span>` : ""}
        </button>
        <button class="nav-btn ${currentTab === "stream" ? "active" : ""}" data-nav="stream">
          ${icon("stream")} Yayın

        </button>
        <button class="nav-btn ${currentTab === "system" ? "active" : ""}" data-nav="system">
          ${icon("settings")} Ayarlar
          ${s.updateState.status === "downloaded" ? `<span class="badge green">Yeni</span>` : ""}
        </button>
      </nav>
      <div class="sidebar-footer">
        <div class="status-row">
          <span><span class="dot ${s.lanRunning ? "green" : ""}"></span>Yerel ağ</span>
          <span>${s.lanRunning ? "Hazır" : s.lanError ? "Hata" : "Kapalı"}</span>
        </div>
        <div class="status-row">
          <span><span class="dot ${s.wanStatus === "online" ? "green" : s.wanEnabled && s.wanConfigured ? "amber" : "muted"}"></span>İnternet</span>
          <span>${s.wanStatus === "online" ? "Hazır" : s.wanEnabled && s.wanConfigured ? "Bağlanıyor" : "Kapalı"}</span>
        </div>

        <div class="status-row">
          <span>Sürüm</span>
          <span class="mono muted">v${escapeHtml(s.appVersion)}</span>
        </div>
      </div>
    </aside>
    <main class="main">${content}</main>
    ${toastText ? `<div class="toast">${escapeHtml(toastText)}</div>` : ""}
  `;

  if (expanded) appRoot.querySelector("details")?.setAttribute("open", "");
  fields?.forEach(field => {
    const next = document.getElementById(field.id);
    if (next && (field === focused || field.value !== field.defaultValue || field.checked !== field.defaultChecked)) {
      next.replaceWith(field);
      if (field === focused) {
        field.focus({ preventScroll: true });
        if (selection) field.setSelectionRange(...selection);
      }
    }
  });
  if (focused instanceof HTMLElement && focused.id && !focused.isConnected) {
    document.getElementById(focused.id)?.focus({ preventScroll: true });
  }
  appRoot.querySelector("main")!.scrollTop = scroll;
  bindEvents(s);
}

function bindEvents(s: DashboardSnapshot): void {
  const api = window.rc;
  const reveal = document.getElementById("reveal");
  if (reveal) reveal.onclick = () => { revealPassword = !revealPassword; render(); };
  appRoot.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) => {
    btn.onclick = () => {
      revealPassword = false;
      appRoot.querySelector("main")!.scrollTop = 0;
      currentTab = btn.dataset.nav as TabId;
      render();
    };
  });

  appRoot.querySelectorAll<HTMLButtonElement>("[data-qr-mode]").forEach((btn) => {
    btn.onclick = () => {
      qrMode = btn.dataset.qrMode as "lan" | "wan";
      render();
    };
  });

  const copyText = (text: string, label: string) => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => showToast(`${label} kopyalandı`));
  };

  const btnCopyUrl = document.getElementById("btn-copy-url");
  if (btnCopyUrl) btnCopyUrl.onclick = () => copyText(qrMode === "lan" ? s.lanUrl : s.wanUrl, qrMode === "wan" ? "Telefon bağlantısı" : "Adres");
  const btnEnableWanQuick = document.getElementById("btn-enable-wan-quick");
  if (btnEnableWanQuick) {
    btnEnableWanQuick.onclick = async () => {
      await api?.setWanSettings({ enabled: true });
      showToast("İnternet üzerinden erişim açıldı");
    };
  }
  const btnCopyCode = document.getElementById("btn-copy-code");
  if (btnCopyCode) btnCopyCode.onclick = () => copyText(s.deviceId, "Cihaz kodu");
  const btnCopyPass = document.getElementById("btn-copy-pass");
  if (btnCopyPass) btnCopyPass.onclick = () => copyText(s.initialPasswordHint ?? "", "Şifre");

  const btnSavePass = document.getElementById("btn-save-pass");
  if (btnSavePass) {
    btnSavePass.onclick = async () => {
      const val = (document.getElementById("input-new-pass") as HTMLInputElement).value;
      const res = await api?.setPassword(val);
      if (res?.ok) {
        const field = document.querySelector<HTMLInputElement>("#input-new-pass");
        if (field) field.value = "";
        showToast("Erişim şifresi güncellendi");
      }
      else showToast(res?.error ?? "Şifre güncellenemedi");
    };
  }

  const btnDisconnectAll = document.getElementById("btn-disconnect-all");
  if (btnDisconnectAll) btnDisconnectAll.onclick = () => void api?.disconnectAll();

  appRoot.querySelectorAll<HTMLButtonElement>("[data-disconnect]").forEach((btn) => {
    btn.onclick = () => void api?.disconnectClient(btn.dataset.disconnect!);
  });

  // Remote PCs
  appRoot.querySelectorAll<HTMLButtonElement>("[data-connect-lan]").forEach((btn) => {
    btn.onclick = () =>
      void api?.openViewer({
        name: btn.dataset.connectName || "LAN Bilgisayar",
        lanAddress: btn.dataset.connectLan,
        lanPort: Number(btn.dataset.connectPort || 48210),
        deviceId: btn.dataset.connectId,
        connectMode: "auto",
      });
  });

  appRoot.querySelectorAll<HTMLButtonElement>("[data-wake]").forEach((btn) => {
    btn.onclick = async () => {
      const res = await api?.wakeDevice(btn.dataset.wake!);
      showToast(res?.ok ? "Wake-on-LAN paketi gönderildi" : res?.error ?? "WoL hatası");
    };
  });

  const readManual = () => {
    const rawCode = (document.getElementById("manual-code") as HTMLInputElement)?.value.trim() || "";
    const normalized = rawCode ? normalizeDeviceId(rawCode) : "";
    const modeEl = document.getElementById("manual-mode") as HTMLSelectElement | null;
    const connectMode = (modeEl?.value || "auto") as "auto" | "lan" | "wan";
    return {
      name: (document.getElementById("manual-name") as HTMLInputElement)?.value.trim() || normalized || "Uzak Bilgisayar",
      lanAddress: (document.getElementById("manual-ip") as HTMLInputElement)?.value.trim() || undefined,
      lanPort: Number((document.getElementById("manual-port") as HTMLInputElement)?.value || 48210),
      deviceId: normalized || undefined,
      rawCode,
      connectMode,
      mac: (document.getElementById("manual-mac") as HTMLInputElement)?.value.trim() || undefined,
    };
  };

  const btnManualConnect = document.getElementById("btn-manual-connect");
  if (btnManualConnect) {
    btnManualConnect.onclick = async () => {
      const t = readManual();
      if (!t.lanAddress && !t.deviceId) {
        return showToast(t.rawCode ? "Geçerli bir cihaz kodu girin (örn. RC7X-94KP)." : "Cihaz kodu veya yerel IP girin.");
      }
      const res = await api?.openViewer({
        name: t.name,
        lanAddress: t.lanAddress,
        lanPort: t.lanPort,
        deviceId: t.deviceId,
        connectMode: t.connectMode,
      });
      if (res && !res.ok && res.error) showToast(res.error);
    };
  }

  const btnManualSave = document.getElementById("btn-manual-save");
  if (btnManualSave) {
    btnManualSave.onclick = async () => {
      const target = readManual();
      if (!target.lanAddress && !target.deviceId) {
        return showToast(target.rawCode ? "Geçerli bir cihaz kodu girin." : "Cihaz kodu veya yerel IP girin.");
      }
      await api?.saveDevice({
        name: target.name,
        lanAddress: target.lanAddress,
        lanPort: target.lanPort,
        deviceId: target.deviceId,
        mac: target.mac,
      });
      showToast("Cihaz kaydedildi");
    };
  }

  appRoot.querySelectorAll<HTMLButtonElement>("[data-connect-saved]").forEach((btn) => {
    btn.onclick = async () => {
      const dev = s.savedDevices.find((d) => d.id === btn.dataset.connectSaved);
      if (!dev) return;
      const res = await api?.openViewer({
        name: dev.name,
        lanAddress: dev.lanAddress,
        lanPort: dev.lanPort,
        deviceId: dev.deviceId,
        signalUrl: dev.signalUrl,
        connectMode: "auto",
      });
      if (res && !res.ok && res.error) showToast(res.error);
    };
  });

  appRoot.querySelectorAll<HTMLButtonElement>("[data-remove-saved]").forEach((btn) => {
    btn.onclick = () => void api?.removeDevice(btn.dataset.removeSaved!);
  });

  // Stream settings
  appRoot.querySelectorAll<HTMLButtonElement>("[data-fps]").forEach((btn) => {
    btn.onclick = () => void api?.updateStreamConfig({ fps: Number(btn.dataset.fps) as StreamFps });
  });
  appRoot.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
    btn.onclick = () =>
      void api?.updateStreamConfig({ contentMode: btn.dataset.mode as StreamContentMode });
  });
  appRoot.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
    btn.onclick = () =>
      void api?.updateStreamConfig({ preset: btn.dataset.preset as StreamPreset });
  });

  const rangeBitrate = document.getElementById("range-bitrate") as HTMLInputElement | null;
  if (rangeBitrate) {
    rangeBitrate.onchange = () =>
      void api?.updateStreamConfig({ preset: "custom", maxBitrateMbps: Number(rangeBitrate.value) });
  }

  const selCodec = document.getElementById("sel-codec") as HTMLSelectElement | null;
  if (selCodec) {
    selCodec.onchange = () => void api?.updateStreamConfig({ codec: selCodec.value as StreamCodec });
  }

  const selScale = document.getElementById("sel-scale") as HTMLSelectElement | null;
  if (selScale) {
    selScale.onchange = () => void api?.updateStreamConfig({ scale: selScale.value as StreamScale });
  }

  const selScreen = document.getElementById("sel-screen") as HTMLSelectElement | null;
  if (selScreen) {
    selScreen.onchange = () => void api?.selectScreen(selScreen.value);
  }

  const chkAudio = document.getElementById("chk-audio") as HTMLInputElement | null;
  if (chkAudio) chkAudio.onchange = () => void api?.updateStreamConfig({ audio: chkAudio.checked });

  const chkMute = document.getElementById("chk-mute-local") as HTMLInputElement | null;
  if (chkMute) chkMute.onchange = () => void api?.updateStreamConfig({ muteLocalAudio: chkMute.checked });

  const chkLowLat = document.getElementById("chk-low-latency") as HTMLInputElement | null;
  if (chkLowLat) {
    chkLowLat.onchange = () => void api?.updateStreamConfig({ lowLatencyPlayout: chkLowLat.checked });
  }

  const chkLanEnabled = document.getElementById("chk-lan-enabled") as HTMLInputElement | null;
  if (chkLanEnabled) {
    chkLanEnabled.onchange = async () => {
      const res = await api?.setLanSettings({
        enabled: chkLanEnabled.checked,
        port: s.lanPort,
        discoveryEnabled: s.lanDiscoveryEnabled,
      });
      showToast(
        chkLanEnabled.checked
          ? res?.ok
            ? "Yerel ağ sunucusu açıldı"
            : res?.error || "Yerel ağ başlatılamadı"
          : "Yerel ağ sunucusu kapatıldı",
      );
    };
  }

  const chkLanDiscovery = document.getElementById("chk-lan-discovery") as HTMLInputElement | null;
  if (chkLanDiscovery) {
    chkLanDiscovery.onchange = async () => {
      await api?.setLanSettings({
        enabled: s.lanEnabled,
        port: s.lanPort,
        discoveryEnabled: chkLanDiscovery.checked,
      });
      showToast(chkLanDiscovery.checked ? "Otomatik yerel ağ keşfi açıldı" : "Otomatik yerel ağ keşfi kapatıldı");
    };
  }

  const btnSaveLan = document.getElementById("btn-save-lan");
  if (btnSaveLan) {
    btnSaveLan.onclick = async () => {
      const port = Number((document.getElementById("input-lan-port") as HTMLInputElement).value);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return showToast("1024 ile 65535 arasında bir port girin.");
      const result = await api?.setLanSettings({
        enabled: s.lanEnabled,
        port,
        discoveryEnabled: s.lanDiscoveryEnabled,
      });
      showToast(result?.ok ? "Yerel ağ portu güncellendi" : result?.error || "Yerel ağ başlatılamadı");
    };
  }

  const btnFirewall = document.getElementById("btn-firewall");
  if (btnFirewall) {
    btnFirewall.onclick = async () => {
      const res = await api?.addFirewallRules();
      showToast(res?.ok ? "Windows Güvenlik Duvarı kuralları eklendi" : res?.error ?? "Yönetici yetkisi gerekli");
    };
  }

  const chkWan = document.getElementById("chk-wan-enabled") as HTMLInputElement | null;
  if (chkWan) {
    chkWan.onchange = async () => {
      await api?.setWanSettings({ enabled: chkWan.checked });
      showToast(chkWan.checked ? "İnternet üzerinden erişim açıldı" : "İnternet üzerinden erişim kapatıldı");
    };
  }

  // System settings
  const btnSavePin = document.getElementById("btn-save-pin");
  if (btnSavePin) {
    btnSavePin.onclick = async () => {
      const pin = (document.getElementById("input-blackout-pin") as HTMLInputElement).value;
      const res = await api?.setBlackoutPin(pin);
      const field = document.querySelector<HTMLInputElement>("#input-blackout-pin");
      if (res?.ok && field) field.value = "";
      showToast(res?.ok ? "PIN kaydedildi" : "En az 4 rakam girin");
    };
  }

  const btnToggleBlackout = document.getElementById("btn-toggle-blackout");
  if (btnToggleBlackout) {
    btnToggleBlackout.onclick = () => void api?.setBlackout(!s.blackout.active, true);
  }

  const chkClip = document.getElementById("chk-clipboard") as HTMLInputElement | null;
  if (chkClip) chkClip.onchange = () => void api?.setClipboardSync(chkClip.checked);

  const chkAuto = document.getElementById("chk-autostart") as HTMLInputElement | null;
  if (chkAuto) chkAuto.onchange = () => void api?.setAutostart(chkAuto.checked, s.startMinimized);

  const chkRunAsAdmin = document.getElementById("chk-run-as-admin") as HTMLInputElement | null;
  if (chkRunAsAdmin) {
    chkRunAsAdmin.onchange = async () => {
      const wantEnabled = chkRunAsAdmin.checked;
      if (!api) {
        s.runAsAdmin = wantEnabled;
        showToast(wantEnabled ? "Yönetici yetkisiyle başlatma açıldı" : "Yönetici yetkisiyle başlatma kapatıldı");
        render();
        return;
      }
      chkRunAsAdmin.disabled = true;
      const res = await api.setRunAsAdmin(wantEnabled);
      chkRunAsAdmin.disabled = false;
      if (!res?.ok) {
        chkRunAsAdmin.checked = s.runAsAdmin;
        if (res?.error) showToast(res.error);
        return;
      }
      if (res.restarted) {
        showToast("Yönetici yetkisiyle yeniden başlatılıyor…");
      } else if (wantEnabled) {
        showToast("Uygulama bundan sonra yönetici yetkisiyle başlatılacak");
      } else {
        showToast(
          s.capabilities.elevated
            ? "Bir sonraki açılışta normal yetkiyle başlatılacak"
            : "Yönetici yetkisiyle başlatma kapatıldı",
        );
      }
    };
  }

  const btnInstallVigem = document.getElementById("btn-install-vigem") as HTMLButtonElement | null;
  if (btnInstallVigem) {
    btnInstallVigem.onclick = async () => {
      btnInstallVigem.disabled = true;
      showToast("ViGEmBus indiriliyor ve kurulum başlatılıyor…");
      const res = await api?.installVigemBus();
      if (res?.vigemAvailable) {
        showToast("ViGEmBus kuruldu ve Sanal Xbox 360 Kolu aktif edildi!");
      } else if (res?.ok) {
        showToast("Kurulum tamamlandı — sürücü algılanmadıysa Yenile'ye basın.");
      } else {
        showToast(res?.error ?? "ViGEmBus kurulamadı.");
      }
      render();
    };
  }

  const btnReconnectVigem = document.getElementById("btn-reconnect-vigem");
  if (btnReconnectVigem) {
    btnReconnectVigem.onclick = async () => {
      const res = await api?.reconnectVigemBus();
      showToast(
        res?.gamepadTargetPlugged
          ? "Sanal Xbox 360 kolu yenilendi ve Windows'a takıldı!"
          : res?.vigemAvailable
            ? res.gamepadLastError
              ? `ViGEmBus algılandı ama kol takılamadı (Hata ${res.gamepadLastError}).`
              : "ViGEmBus algılandı — sanal kol hazır."
            : "ViGEmBus henüz algılanmadı.",
      );
    };
  }

  const chkAlwaysPlugXbox = document.getElementById("chk-always-plug-xbox") as HTMLInputElement | null;
  if (chkAlwaysPlugXbox) {
    chkAlwaysPlugXbox.onchange = async () => {
      const diag = await api?.setAlwaysPlugXbox(chkAlwaysPlugXbox.checked);
      if (chkAlwaysPlugXbox.checked) {
        showToast(
          diag?.targetPlugged
            ? "Sanal Xbox 360 kolu takıldı ve başlangıçta hazır tutulacak"
            : "Ayar kaydedildi — kol takılamadı, Kolu Yenile'yi deneyin",
        );
      } else {
        showToast("Sanal kol yalnızca telefon Joystick modundayken takılacak");
      }
    };
  }

  const btnOpenJoyCpl = document.getElementById("btn-open-joy-cpl");
  if (btnOpenJoyCpl) {
    btnOpenJoyCpl.onclick = async () => {
      const res = await api?.openJoyCpl();
      if (res && !res.ok && res.error) showToast(res.error);
    };
  }

  const chkAutoUpdate = document.getElementById("chk-auto-update") as HTMLInputElement | null;
  if (chkAutoUpdate) chkAutoUpdate.onchange = () => void api?.setAutoUpdate(chkAutoUpdate.checked);

  const btnCheckUpdates = document.getElementById("btn-check-updates");
  if (btnCheckUpdates) {
    btnCheckUpdates.onclick = () => {
      showToast("Güncellemeler denetleniyor…");
      void api?.checkForUpdates();
    };
  }

  const btnInstallUpdate = document.getElementById("btn-install-update");
  if (btnInstallUpdate) {
    btnInstallUpdate.onclick = async () => {
      let res = await api?.installUpdate(false);
      if (res && !res.ok && res.clients?.length) {
        const proceed = window.confirm(
          `Aktif bağlantılar var (${res.clients.join(", ")}). Güncellemeyi şimdi kurup uygulamayı yeniden başlatmak istiyor musunuz?`,
        );
        if (!proceed) return;
        res = await api?.installUpdate(true);
      }
      if (res?.ok) showToast("Güncelleme kuruluyor, uygulama yeniden açılacak…");
    };
  }
}

async function boot(): Promise<void> {
  if (window.rc) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        snapshot = await window.rc.getSnapshot();
        break;
      } catch (err) {
        if (attempt === 4) {
          appRoot.innerHTML = `<div style="padding:32px;color:var(--ink)"><h2>RemoteControl başlatılamadı</h2><p class="muted">${escapeHtml(err instanceof Error ? err.message : String(err))}</p></div>`;
          return;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (!qrModeInitialized && snapshot) {
      qrMode = snapshot.lanRunning
        ? "lan"
        : snapshot.wanConfigured && snapshot.wanEnabled
          ? "wan"
          : "lan";
      qrModeInitialized = true;
    }
    window.rc.onSnapshot((next) => {
      snapshot = next;
      const active = document.activeElement;
      // Keep native pickers and slider drags intact while discovery updates arrive.
      if (active instanceof HTMLSelectElement || (active instanceof HTMLInputElement && active.type === "range")) {
        active.onblur = () => queueMicrotask(render);
        return;
      }
      render();
    });
  } else {
    snapshot = createMockSnapshot();
  }
  render();
}

void boot();
