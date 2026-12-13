import { renderSVG } from "uqr";
import {
  DEFAULT_STREAM_CONFIG,
  STREAM_CODEC_OPTIONS,
  STREAM_FPS_OPTIONS,
  STREAM_SCALE_OPTIONS,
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
    lanPort: 48210,
    lanAddresses: ["192.168.1.42"],
    lanUrl: "http://192.168.1.42:48210",
    wanEnabled: false,
    wanStatus: "disabled",
    wanSignalUrl: "",
    wanAccessToken: "",
    wanUrl: "",
    screens: [
      { id: "1", name: "ROG PG279Q (Birincil)", width: 2560, height: 1440, primary: true, refreshRate: 144 },
      { id: "2", name: "Dell U2720Q", width: 1920, height: 1080, primary: false, refreshRate: 60 },
    ],
    activeScreenId: "1",
    stream: { ...DEFAULT_STREAM_CONFIG, fps: 60, contentMode: "gaming", preset: "auto" },
    capabilities: {
      elevated: true,
      gamepadBackend: "vigem",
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
    connectedClients: [
      { peerId: "lan-demo-1", label: "Pixel 9 Pro (LAN)", lanDirect: true, connectedAt: Date.now() - 45000 },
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
  if (!text) return `<div class="muted" style="text-align:center;color:#334155">URL yok</div>`;
  return renderSVG(text, { ecc: "M", border: 1 });
}

function renderOverview(s: DashboardSnapshot): string {
  const activeUrl = qrMode === "lan" ? s.lanUrl : s.wanUrl;
  const qrSvg = renderQrSvg(activeUrl);
  const modeLabel =
    s.stream.contentMode === "gaming"
      ? "Oyun / Akıcı"
      : s.stream.contentMode === "desktop"
        ? "Masaüstü / Keskin"
        : "Dengeli";

  return `
    <div class="header-bar">
      <div>
        <h1 class="page-title">Kontrol Merkezi</h1>
        <p class="page-sub">Aynı ağda sıfır bulut, &lt;1ms LAN sinyalizasyonu ve 60–120 FPS akış</p>
      </div>
      <div class="row">
        <span class="badge ${s.lanEnabled ? "green" : ""}">
          <span class="dot ${s.lanEnabled ? "green" : "muted"}"></span>
          LAN ${s.lanEnabled ? `:${s.lanPort}` : "Kapalı"}
        </span>
        <span class="badge ${s.capabilities.elevated ? "cyan" : "amber"}">
          ${s.capabilities.elevated ? "Yönetici Yetkili (DXGI)" : "Standart Yetki"}
        </span>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Hızlı Bağlantı (QR / LAN)</h2>
          <div class="seg">
            <button data-qr-mode="lan" class="${qrMode === "lan" ? "active" : ""}">LAN Doğrudan</button>
            <button data-qr-mode="wan" class="${qrMode === "wan" ? "active" : ""}">İnternet</button>
          </div>
        </div>
        <div class="qr-wrap">
          <div class="qr-box">${qrSvg}</div>
          <div style="flex:1;display:flex;flex-direction:column;gap:10px">
            <div>
              <div class="muted">${qrMode === "lan" ? "Yerel Ağ Adresi (Aynı Wi-Fi)" : "İnternet Bağlantı Adresi"}</div>
              <div class="mono" style="font-size:13px;margin-top:4px;word-break:break-all;color:#7dd3fc">
                ${escapeHtml(activeUrl || (qrMode === "wan" ? "Yayın ayarlarından Cloudflare Worker URL girin" : "LAN kapalı"))}
              </div>
            </div>
            <div class="row">
              <button class="btn sm" id="btn-copy-url">Adresi Kopyala</button>
              <button class="btn sm" id="btn-copy-code">Kodu Kopyala</button>
            </div>
            <div class="muted">
              Telefonunuzdan QR kodu tarayın; şifre girdikten sonra doğrudan ${s.stream.fps} FPS bağlantı başlar.
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Cihaz Kimliği & Erişim Şifresi</h2>
          <span class="badge cyan">${escapeHtml(s.hostName)}</span>
        </div>
        <div class="code-box">
          <span>${escapeHtml(s.deviceId)}</span>
          <span class="badge">${s.screens.length} Ekran</span>
        </div>
        ${
          s.initialPasswordHint
            ? `<div class="between" style="background:rgba(56,189,248,.08);border:1px solid rgba(56,189,248,.25);padding:9px 12px;border-radius:9px">
                 <span class="muted">Başlangıç Şifresi: <strong class="mono" style="color:#e0f2fe;font-size:14px">${escapeHtml(s.initialPasswordHint)}</strong></span>
                 <button class="btn sm" id="btn-copy-pass">Kopyala</button>
               </div>`
            : `<div class="muted">Özel erişim şifresi tanımlı (scrypt ile şifrelenmiş).</div>`
        }
        <div class="row">
          <input type="password" id="input-new-pass" placeholder="Yeni erişim şifresi (min 4 karakter)" style="flex:1" />
          <button class="btn primary" id="btn-save-pass">Şifreyi Güncelle</button>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Aktif Bağlantılar (${s.connectedClients.length})</h2>
          ${
            s.connectedClients.length > 0
              ? `<button class="btn danger sm" id="btn-disconnect-all">Tümünü Kes</button>`
              : ""
          }
        </div>
        ${
          s.connectedClients.length === 0
            ? `<div class="muted">Şu an bağlı istemci yok. Telefon veya başka bir PC'den bağlandığınızda burada görünür.</div>`
            : `<div class="list">
                ${s.connectedClients
                  .map(
                    (c) => `
                  <div class="list-item">
                    <div>
                      <div style="font-weight:600">${escapeHtml(c.label)}</div>
                      <div class="muted">${c.lanDirect ? "LAN Doğrudan P2P" : "İnternet P2P"}</div>
                    </div>
                    <button class="btn danger sm" data-disconnect="${escapeHtml(c.peerId)}">Kes</button>
                  </div>`,
                  )
                  .join("")}
              </div>`
        }
      </div>

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Aktif Yayın Profili</h2>
          <button class="btn sm" data-nav="stream">Detaylı Ayarlar →</button>
        </div>
        <div class="list">
          <div class="list-item">
            <span class="muted">Hedef Kare Hızı & Mod</span>
            <strong>${s.stream.fps} FPS • ${modeLabel}</strong>
          </div>
          <div class="list-item">
            <span class="muted">Bit Hızı & Kodek</span>
            <strong>${s.stream.preset === "auto" ? "Otomatik (LAN 30–40 Mbps)" : s.stream.preset === "custom" ? `${s.stream.maxBitrateMbps} Mbps` : s.stream.preset.toUpperCase()} • ${s.stream.codec.toUpperCase()}</strong>
          </div>
          <div class="list-item">
            <span class="muted">Kontrolcü Motoru</span>
            <strong>${s.capabilities.gamepadBackend === "vigem" ? "ViGEmBus (Sanal Xbox 360)" : "Klavye + Göreceli Fare Köprüsü"}</strong>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderRemote(s: DashboardSnapshot): string {
  return `
    <div class="header-bar">
      <div>
        <h1 class="page-title">Uzak Bilgisayarlar (PC → PC)</h1>
        <p class="page-sub">Yerel ağdaki RemoteControl bilgisayarları otomatik bulunur; tek tıkla 60–120 FPS bağlanın</p>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Yerel Ağda Otomatik Bulunanlar (${s.discoveredHosts.length})</h2>
        <span class="badge green"><span class="dot green"></span>UDP Keşif Aktif</span>
      </div>
      ${
        s.discoveredHosts.length === 0
          ? `<div class="muted">Aynı ağda başka bir RemoteControl Host açık olduğunda otomatik listelenir.</div>`
          : `<div class="list">
              ${s.discoveredHosts
                .map(
                  (h) => `
                <div class="list-item">
                  <div>
                    <div class="row">
                      <strong>${escapeHtml(h.hostName)}</strong>
                      <span class="badge green">LAN</span>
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
        <h2 class="card-title">Manuel Bağlan (LAN IP veya Cihaz Kodu)</h2>
        <div class="field">
          <label>Bilgisayar Adı</label>
          <input type="text" id="manual-name" placeholder="Örn. Masaüstü PC" />
        </div>
        <div class="row">
          <div class="field" style="flex:2">
            <label>LAN IP Adresi (Doğrudan P2P için)</label>
            <input type="text" id="manual-ip" placeholder="192.168.1.42" />
          </div>
          <div class="field" style="flex:1">
            <label>Port</label>
            <input type="number" id="manual-port" value="48210" />
          </div>
        </div>
        <div class="row">
          <div class="field" style="flex:1">
            <label>Cihaz Kodu (İnternet için)</label>
            <input type="text" id="manual-code" placeholder="RC7X-94KP" />
          </div>
          <div class="field" style="flex:1">
            <label>MAC Adresi (Opsiyonel WoL)</label>
            <input type="text" id="manual-mac" placeholder="AA:BB:CC:DD:EE:FF" />
          </div>
        </div>
        <div class="row">
          <button class="btn primary" id="btn-manual-connect">İzleyiciyi Aç ve Bağlan</button>
          <button class="btn" id="btn-manual-save">Kaydet</button>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">Kayıtlı Bilgisayarlar (${s.savedDevices.length})</h2>
        ${
          s.savedDevices.length === 0
            ? `<div class="muted">Henüz kayıtlı bilgisayar yok.</div>`
            : `<div class="list">
                ${s.savedDevices
                  .map(
                    (d) => `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(d.name)}</strong>
                      <div class="muted mono">${escapeHtml(d.lanAddress ? `${d.lanAddress}:${d.lanPort ?? 48210}` : d.deviceId ?? "")}</div>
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
        <h1 class="page-title">Yayın & Oyun Performansı</h1>
        <p class="page-sub">Değişiklikler aktif bağlantılara anında uygulanır (yeniden bağlanmaya gerek yok)</p>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h2 class="card-title">Kare Hızı & İçerik Modu</h2>
        <div class="field">
          <label>Hedef Kare Hızı (FPS)</label>
          <div class="seg">
            ${STREAM_FPS_OPTIONS.map(
              (f) => `<button data-fps="${f}" class="${st.fps === f ? "active" : ""}">${f} FPS</button>`,
            ).join("")}
          </div>
        </div>
        <div class="field">
          <label>Kodlayıcı Önceliği</label>
          <div class="seg">
            <button data-mode="gaming" class="${st.contentMode === "gaming" ? "active" : ""}">Oyun / Akıcı</button>
            <button data-mode="balanced" class="${st.contentMode === "balanced" ? "active" : ""}">Dengeli</button>
            <button data-mode="desktop" class="${st.contentMode === "desktop" ? "active" : ""}">Masaüstü / Keskin</button>
          </div>
          <span class="muted">Oyun modu motion + maintain-framerate ile hareketli sahnelerde FPS'yi korur.</span>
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

      <div class="card">
        <h2 class="card-title">Bit Hızı, Kodek & Ölçekleme</h2>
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
    </div>

    <div class="grid-2">
      <div class="card">
        <h2 class="card-title">Sistem Sesi & Düşük Gecikme</h2>
        <div class="switch-row">
          <div>
            <div>Sistem Sesini Aktar (Opus Stereo)</div>
            <div class="muted">Oyun ve masaüstü sesini 10ms düşük gecikmeli Opus ile aktarır</div>
          </div>
          <input type="checkbox" id="chk-audio" ${st.audio ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Yayın Sırasında Bilgisayarın Kendi Sesini Kapat</div>
            <div class="muted">Ses yalnızca uzak cihaza gider (loopback-with-mute)</div>
          </div>
          <input type="checkbox" id="chk-mute-local" ${st.muteLocalAudio ? "checked" : ""} />
        </div>
        <div class="switch-row">
          <div>
            <div>Sıfır Tampon Oynatma (playoutDelayHint = 0)</div>
            <div class="muted">Aynı ağda oyun için minimum jitter buffer gecikmesi</div>
          </div>
          <input type="checkbox" id="chk-low-latency" ${st.lowLatencyPlayout ? "checked" : ""} />
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">Hibrit Ağ (LAN & Opsiyonel İnternet)</h2>
        <div class="row">
          <div class="field" style="flex:1">
            <label>LAN Sunucu Portu (TCP)</label>
            <input type="number" id="input-lan-port" value="${s.lanPort}" />
          </div>
          <button class="btn" id="btn-save-lan" style="margin-top:18px">LAN Kaydet</button>
          <button class="btn" id="btn-firewall" style="margin-top:18px">Güvenlik Duvarı İzni</button>
        </div>
        <div class="field">
          <label>Cloudflare Worker URL (Dış Ağ İçin Opsiyonel)</label>
          <input type="text" id="input-wan-url" value="${escapeHtml(s.wanSignalUrl)}" placeholder="https://remotecontrol-signal.kullanici.workers.dev" />
        </div>
        <div class="row">
          <input type="password" id="input-wan-token" value="${escapeHtml(s.wanAccessToken)}" placeholder="Access Token (opsiyonel)" style="flex:1" />
          <label class="row" style="font-size:12.5px"><input type="checkbox" id="chk-wan-enabled" ${s.wanEnabled ? "checked" : ""} /> Aktif</label>
          <button class="btn primary sm" id="btn-save-wan">Kaydet</button>
        </div>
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
        <h2 class="card-title">Uygulama Güncelleme (GitHub)</h2>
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
          ? `<div style="background:rgba(34,197,94,.08);border:1px solid rgba(34,197,94,.25);padding:10px 12px;border-radius:9px;white-space:pre-wrap;font-size:12.5px;color:#cbd5e1">${escapeHtml(u.notes || "Yeni sürüm kurulum için hazır.")}</div>`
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
    <div class="header-bar">
      <div>
        <h1 class="page-title">Gizlilik & Sistem</h1>
        <p class="page-sub">Gizlilik karartması (Blackout), pano senkronizasyonu, WoL, Windows entegrasyonu ve GitHub güncellemeleri</p>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Gizlilik Karartması (Blackout)</h2>
          <span class="badge ${s.blackout.active ? "amber" : ""}">${s.blackout.active ? "Aktif" : "Kapalı"}</span>
        </div>
        <p class="muted" style="margin:0">
          Uzak oturum sırasında bilgisayarın fiziksel monitörlerini kapatır/karartır ve yerel klavye-fareyi kilitler; siz uzaktan kontrol etmeye devam edersiniz.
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
        <h2 class="card-title">Windows & Kontrol Ayarları</h2>
        <div class="switch-row">
          <div>
            <div>İki Yönlü Pano Senkronizasyonu</div>
            <div class="muted">Kopyalanan metinler host ve istemci arasında otomatik paylaşılır</div>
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
            <div>Yönetici Yetkisi (UAC / Yönetici Pencereleri)</div>
            <div class="muted">${s.capabilities.elevated ? "Yönetici olarak çalışıyor — tüm pencereler kontrol edilebilir." : "Yönetici pencerelerini kontrol etmek için yükseltin."}</div>
          </div>
          ${
            s.capabilities.elevated
              ? `<span class="badge green">Aktif</span>`
              : `<button class="btn sm" id="btn-elevate">Yönetici Başlat</button>`
          }
        </div>
        <div class="switch-row">
          <div>
            <div>Bu Bilgisayarın MAC Adresi (WoL)</div>
            <div class="muted mono">${escapeHtml(s.macAddress ?? "Bulunamadı")}</div>
          </div>
          <span class="badge">Acil Tuş Bırak: Ctrl+Alt+Shift+Backspace</span>
        </div>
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

  appRoot.innerHTML = `
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">RC</div>
        <div>
          <div class="brand-title">RemoteControl</div>
          <div class="brand-sub">Ultra Düşük Gecikme</div>
        </div>
      </div>
      <nav class="nav">
        <button class="nav-btn ${currentTab === "overview" ? "active" : ""}" data-nav="overview">
          <span>Genel Bakış</span>
          ${s.connectedClients.length > 0 ? `<span class="badge green">${s.connectedClients.length}</span>` : ""}
        </button>
        <button class="nav-btn ${currentTab === "remote" ? "active" : ""}" data-nav="remote">
          <span>Uzak Bilgisayarlar</span>
          ${s.discoveredHosts.length > 0 ? `<span class="badge cyan">${s.discoveredHosts.length}</span>` : ""}
        </button>
        <button class="nav-btn ${currentTab === "stream" ? "active" : ""}" data-nav="stream">
          <span>Yayın & Oyun</span>
          <span class="badge">${s.stream.fps}</span>
        </button>
        <button class="nav-btn ${currentTab === "system" ? "active" : ""}" data-nav="system">
          <span>Gizlilik & Sistem</span>
          ${s.updateState.status === "downloaded" ? `<span class="badge green">Yeni</span>` : ""}
        </button>
      </nav>
      <div class="sidebar-footer">
        <div class="status-row">
          <span><span class="dot ${s.lanEnabled ? "green" : "muted"}"></span>LAN Sunucu</span>
          <span class="mono">${s.lanEnabled ? `:${s.lanPort}` : "Kapalı"}</span>
        </div>
        <div class="status-row">
          <span><span class="dot ${s.wanStatus === "online" ? "green" : s.wanEnabled ? "amber" : "muted"}"></span>İnternet</span>
          <span>${s.wanEnabled ? s.wanStatus : "Kapalı"}</span>
        </div>
        <div class="status-row">
          <span>Gamepad</span>
          <span class="muted">${s.capabilities.gamepadBackend === "vigem" ? "ViGEm X360" : "KB+Fare"}</span>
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

  bindEvents(s);
}

function bindEvents(s: DashboardSnapshot): void {
  const api = window.rc;

  appRoot.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) => {
    btn.onclick = () => {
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
  if (btnCopyUrl) btnCopyUrl.onclick = () => copyText(qrMode === "lan" ? s.lanUrl : s.wanUrl, "Adres");
  const btnCopyCode = document.getElementById("btn-copy-code");
  if (btnCopyCode) btnCopyCode.onclick = () => copyText(s.deviceId, "Cihaz kodu");
  const btnCopyPass = document.getElementById("btn-copy-pass");
  if (btnCopyPass) btnCopyPass.onclick = () => copyText(s.initialPasswordHint ?? "", "Şifre");

  const btnSavePass = document.getElementById("btn-save-pass");
  if (btnSavePass) {
    btnSavePass.onclick = async () => {
      const val = (document.getElementById("input-new-pass") as HTMLInputElement).value;
      const res = await api?.setPassword(val);
      if (res?.ok) showToast("Erişim şifresi güncellendi");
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
      });
  });

  appRoot.querySelectorAll<HTMLButtonElement>("[data-wake]").forEach((btn) => {
    btn.onclick = async () => {
      const res = await api?.wakeDevice(btn.dataset.wake!);
      showToast(res?.ok ? "Wake-on-LAN paketi gönderildi" : res?.error ?? "WoL hatası");
    };
  });

  const readManual = () => ({
    name: (document.getElementById("manual-name") as HTMLInputElement)?.value.trim() || "Uzak Bilgisayar",
    lanAddress: (document.getElementById("manual-ip") as HTMLInputElement)?.value.trim() || undefined,
    lanPort: Number((document.getElementById("manual-port") as HTMLInputElement)?.value || 48210),
    deviceId: (document.getElementById("manual-code") as HTMLInputElement)?.value.trim() || undefined,
    mac: (document.getElementById("manual-mac") as HTMLInputElement)?.value.trim() || undefined,
  });

  const btnManualConnect = document.getElementById("btn-manual-connect");
  if (btnManualConnect) {
    btnManualConnect.onclick = () => {
      const t = readManual();
      void api?.openViewer({
        ...t,
        signalUrl: s.wanSignalUrl || undefined,
        accessToken: s.wanAccessToken || undefined,
      });
    };
  }

  const btnManualSave = document.getElementById("btn-manual-save");
  if (btnManualSave) {
    btnManualSave.onclick = async () => {
      await api?.saveDevice(readManual());
      showToast("Cihaz kaydedildi");
    };
  }

  appRoot.querySelectorAll<HTMLButtonElement>("[data-connect-saved]").forEach((btn) => {
    btn.onclick = () => {
      const dev = s.savedDevices.find((d) => d.id === btn.dataset.connectSaved);
      if (dev) void api?.openViewer(dev);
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

  const btnSaveLan = document.getElementById("btn-save-lan");
  if (btnSaveLan) {
    btnSaveLan.onclick = async () => {
      const port = Number((document.getElementById("input-lan-port") as HTMLInputElement).value);
      await api?.setLanSettings({ enabled: true, port, discoveryEnabled: true });
      showToast(`LAN sunucusu :${port} portunda güncellendi`);
    };
  }

  const btnFirewall = document.getElementById("btn-firewall");
  if (btnFirewall) {
    btnFirewall.onclick = async () => {
      const res = await api?.addFirewallRules();
      showToast(res?.ok ? "Windows Güvenlik Duvarı kuralları eklendi" : res?.error ?? "Yönetici yetkisi gerekli");
    };
  }

  const btnSaveWan = document.getElementById("btn-save-wan");
  if (btnSaveWan) {
    btnSaveWan.onclick = async () => {
      const signalUrl = (document.getElementById("input-wan-url") as HTMLInputElement).value;
      const accessToken = (document.getElementById("input-wan-token") as HTMLInputElement).value;
      const enabled = (document.getElementById("chk-wan-enabled") as HTMLInputElement).checked;
      await api?.setWanSettings({ enabled, signalUrl, accessToken });
      showToast("İnternet sinyalizasyon ayarları kaydedildi");
    };
  }

  // System settings
  const btnSavePin = document.getElementById("btn-save-pin");
  if (btnSavePin) {
    btnSavePin.onclick = async () => {
      const pin = (document.getElementById("input-blackout-pin") as HTMLInputElement).value;
      const res = await api?.setBlackoutPin(pin);
      showToast(res?.ok ? "Blackout PIN kaydedildi" : "En az 4 rakam girin");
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

  const btnElevate = document.getElementById("btn-elevate");
  if (btnElevate) btnElevate.onclick = () => void api?.relaunchAsAdmin();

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
    snapshot = await window.rc.getSnapshot();
    window.rc.onSnapshot((next) => {
      snapshot = next;
      render();
    });
  } else {
    snapshot = createMockSnapshot();
  }
  render();
}

void boot();
