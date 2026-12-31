// Police du site (Poppins), embarquée dans l'appli : fonctionne aussi hors ligne
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import { io } from "socket.io-client";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
// Le CHANGELOG.md du dépôt, embarqué tel quel dans l'appli au moment du build
import changelogMarkdown from "../CHANGELOG.md?raw";
import { emitTo, listen } from "@tauri-apps/api/event";
// fetch côté Rust : pas de CORS entre l'app (tauri.localhost) et le site
import { fetch } from "@tauri-apps/plugin-http";
import { load } from "@tauri-apps/plugin-store";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import {
    isPermissionGranted,
    requestPermission,
    sendNotification,
} from "@tauri-apps/plugin-notification";

const SITE_URL = import.meta.env.VITE_SITE_URL ?? "https://www.halles-des-douze.fr";
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL ?? SITE_URL;
const SOCKET_PATH = import.meta.env.VITE_SOCKET_PATH ?? "/socket.io";

const LINK_TIMEOUT_MS = 10 * 60 * 1000;
const LINK_POLL_MS = 2000;
const LINK_NETWORK_ERRORS_BEFORE_WARNING = 3;

const HISTORY_RETENTION_MS = 10 * 24 * 60 * 60 * 1000; // 10 jours (purge du fichier côté Rust)

// Bannière affichée si le profil n'en a pas (ou si /api/desktop/me ne la renvoie pas)
const DEFAULT_BANNER_PATH = "/images/profils/banners/10.jpg";

const DEFAULT_SOUND_URL = "/sounds/notification.ogg";
const SOUND_MIN_INTERVAL_MS = 800; // pas de rafale de sons

const DEFAULT_PREFS = {
    theme: "system",           // "light" | "dark" | "system"
    mode: "custom",            // "custom" (overlay) | "windows"
    corner: "bottom-right",    // top-left | top-right | bottom-left | bottom-right
    sound: {
        source: "default",     // "default" | "custom"
        customName: null,      // nom du fichier choisi (affichage)
        volume: 60,            // 0 à 100
        muted: false,
    },
};

const $ = (id) => document.getElementById(id);

const svg = (paths) => `<svg viewBox="0 0 24 24">${paths}</svg>`;

const ICONS = {
    volume: svg('<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>'),
    muted: svg('<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>'),
    success: svg('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'),
    info: svg('<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
    warning: svg('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>'),
    error: svg('<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>'),
};

const NOTIFICATION_TYPES = ["success", "info", "warning", "error"];

const els = {
    screens: {
        loading: $("screen-loading"),
        login: $("screen-login"),
        linking: $("screen-linking"),
        connected: $("screen-connected"),
    },
    btnMute: $("btn-mute"),
    btnVersion: $("btn-version"),
    updateBanner: $("update-banner"),
    updateVersion: $("update-version"),
    updateStatus: $("update-status"),
    updateProgress: $("update-progress"),
    updateProgressBar: $("update-progress-bar"),
    btnUpdateNotes: $("btn-update-notes"),
    btnUpdateInstall: $("btn-update-install"),
    btnCheckUpdate: $("btn-check-update"),
    updateCheckStatus: $("update-check-status"),
    changelogModal: $("changelog-modal"),
    changelogBody: $("changelog-body"),

    loginError: $("login-error"),
    btnLink: $("btn-link"),
    linkCode: $("link-code"),
    linkStatus: $("link-status"),
    btnReopen: $("btn-reopen"),
    btnCancel: $("btn-cancel"),

    avatar: $("user-avatar"),
    banner: $("user-banner"),
    avatarDot: $("avatar-dot"),
    statToday: $("stat-today"),
    statWeek: $("stat-week"),
    feedCount: $("feed-count"),
    userName: $("user-name"),
    statusDot: $("status-dot"),
    statusText: $("status-text"),
    autostart: $("opt-autostart"),
    btnTest: $("btn-test"),
    btnLogout: $("btn-logout"),

    history: $("history"),
    historyCount: $("history-count"),
    btnClearHistory: $("btn-clear-history"),

    themeButtons: [...document.querySelectorAll(".theme-btn")],
    modeRadios: [...document.querySelectorAll('input[name="mode"]')],
    cornerGroup: $("corner-group"),
    cornerButtons: [...document.querySelectorAll(".corner-btn")],
    soundSourceRadios: [...document.querySelectorAll('input[name="sound-source"]')],
    soundFileName: $("sound-file-name"),
    btnChooseSound: $("btn-choose-sound"),
    soundError: $("sound-error"),
    soundVolume: $("sound-volume"),
    soundVolumeValue: $("sound-volume-value"),
    soundMuted: $("sound-muted"),
    windowsSoundHint: $("windows-sound-hint"),
};

let store = null;
let prefs = structuredClone(DEFAULT_PREFS);
let socket = null;
let pollTimer = null;
let historyItems = [];
let customSoundUrl = null;
let lastSoundAt = 0;

/* ================= Utilitaires ================= */

function toHex(bytes) {
    return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(size = 32) {
    const bytes = new Uint8Array(size);
    crypto.getRandomValues(bytes);
    return toHex(bytes);
}

async function sha256Hex(text) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return toHex(new Uint8Array(digest));
}

function formatCode(hash) {
    return `${hash.slice(0, 3)}-${hash.slice(3, 6)}`.toUpperCase();
}

function absoluteUrl(path) {
    if (!path) return SITE_URL;
    return path.startsWith("http") ? path : `${SITE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
}

function showScreen(name) {
    Object.entries(els.screens).forEach(([key, el]) => {
        el.classList.toggle("hidden", key !== name);
    });

    // « Déconnecter » est dans la barre du haut : seulement une fois connecté
    els.btnLogout.classList.toggle("hidden", name !== "connected");
}

function setStatus(state) {
    els.statusDot.className = `dot ${state}`;
    els.avatarDot.className = `avatar-dot ${state}`;
    els.statusText.textContent = {
        online: "Connecté, en écoute",
        offline: "Hors ligne, reconnexion…",
        connecting: "Connexion…",
    }[state];
}

/* ================= Version et changelog ================= */

const CHANGELOG_KINDS = {
    "ajouté": "added",
    "modifié": "changed",
    "corrigé": "fixed",
    "supprimé": "removed",
};

let appVersion = null;

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (c) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#39;",
    })[c]);
}

/** Markdown en ligne : liens réduits à leur texte, **gras** et `code` */
function inlineMarkdown(text) {
    return escapeHtml(text)
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function formatChangelogDate(value) {
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
}

/** Convertit le CHANGELOG.md (format Keep a Changelog) en HTML pour la modale */
function renderChangelog(markdown) {
    const out = [];
    let started = false;
    let listDepth = 0;

    const closeLists = (depth = 0) => {
        while (listDepth > depth) {
            out.push("</ul>");
            listDepth -= 1;
        }
    };

    for (const line of markdown.replace(/\r/g, "").split("\n")) {
        // ## [0.3.0] - 2026-12-26
        if (line.startsWith("## ")) {
            closeLists();
            if (started) out.push("</section>");
            started = true;

            const match = line.slice(3).trim().match(/^\[?([^\]\s]+)\]?(?:\s*-\s*(.+))?$/);
            const version = match ? match[1] : line.slice(3).trim();
            const date = match?.[2] ? formatChangelogDate(match[2].trim()) : "";
            const current = version === appVersion;

            out.push(`<section class="cl-version${current ? " current" : ""}">`);
            out.push(`<div class="cl-head"><span class="cl-tag">v${escapeHtml(version)}</span>`);
            if (current) out.push(`<span class="cl-current">Version installée</span>`);
            if (date) out.push(`<span class="cl-date">${escapeHtml(date)}</span>`);
            out.push("</div>");
            continue;
        }

        if (!started) continue;

        // Séparateurs et références de liens en bas du fichier
        if (line.trim() === "---" || /^\[[^\]]+\]:/.test(line)) {
            closeLists();
            continue;
        }

        if (line.startsWith("### ")) {
            closeLists();
            const title = line.slice(4).trim();
            const kind = CHANGELOG_KINDS[title.toLowerCase()] ?? "other";
            out.push(`<h4 class="cl-kind cl-${kind}">${escapeHtml(title)}</h4>`);
            continue;
        }

        const item = line.match(/^(\s*)- (.*)$/);
        if (item) {
            const depth = Math.floor(item[1].length / 2) + 1;
            while (listDepth < depth) {
                out.push("<ul>");
                listDepth += 1;
            }
            closeLists(depth);
            out.push(`<li>${inlineMarkdown(item[2])}</li>`);
            continue;
        }

        if (line.trim() === "") continue;

        closeLists();
        out.push(`<p>${inlineMarkdown(line.trim())}</p>`);
    }

    closeLists();
    if (started) out.push("</section>");

    return out.join("");
}

async function initVersion() {
    try {
        appVersion = await getVersion();
    } catch {
        appVersion = null;
    }

    els.btnVersion.textContent = appVersion ? `v${appVersion}` : "Changelog";

    // Point vert tant que les nouveautés de cette version n'ont pas été ouvertes
    const lastSeen = await store.get("lastSeenVersion");
    els.btnVersion.classList.toggle("has-new", Boolean(appVersion) && lastSeen !== appVersion);
}

async function openChangelog() {
    els.changelogBody.innerHTML = renderChangelog(changelogMarkdown);
    els.changelogModal.classList.remove("hidden");
    els.changelogBody.scrollTop = 0;

    if (appVersion) {
        els.btnVersion.classList.remove("has-new");
        await store.set("lastSeenVersion", appVersion);
    }
}

function closeChangelog() {
    els.changelogModal.classList.add("hidden");
}

/* ================= Mises à jour automatiques ================= */

const RELEASES_URL = "https://github.com/Hallesdesdouze/notifications-app/releases";
const UPDATE_FIRST_CHECK_DELAY_MS = 5 * 1000;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // toutes les 6 heures

let pendingUpdate = null;
let updating = false;

function setCheckStatus(text) {
    els.updateCheckStatus.textContent = text;
}

/** Lit le latest.json de la dernière release GitHub et affiche le bandeau si une version plus récente existe */
async function checkForUpdate({ manual = false } = {}) {
    if (updating) return;

    if (manual) {
        els.btnCheckUpdate.disabled = true;
        setCheckStatus("Recherche en cours…");
    }

    try {
        const update = await check();

        if (!update) {
            pendingUpdate = null;
            els.updateBanner.classList.add("hidden");
            els.btnVersion.classList.remove("has-update");
            if (manual) setCheckStatus(`Vous avez la dernière version${appVersion ? ` (v${appVersion})` : ""}.`);
            return;
        }

        pendingUpdate = update;
        els.updateVersion.textContent = `v${update.version}`;
        els.updateBanner.classList.remove("hidden");
        els.btnVersion.classList.add("has-update");
        setCheckStatus(`La version v${update.version} est disponible.`);

        // Une seule notification par nouvelle version, même si l'appli reste dans la zone de notification
        const notified = await store.get("updateNotifiedVersion");
        if (notified !== update.version) {
            await store.set("updateNotifiedVersion", update.version);
            displayNotification({
                title: "Mise à jour disponible",
                message: `La version v${update.version} de l'application est prête. Ouvrez l'application pour l'installer en un clic.`,
                url: null,
                type: "info",
            });
        }
    } catch (err) {
        console.error("Vérification des mises à jour impossible", err);
        if (manual) setCheckStatus("Impossible de vérifier les mises à jour pour le moment.");
    } finally {
        els.btnCheckUpdate.disabled = false;
    }
}

/** Télécharge la mise à jour signée, l'installe, puis redémarre l'appli */
async function installUpdate() {
    if (!pendingUpdate || updating) return;

    updating = true;
    els.btnUpdateInstall.disabled = true;
    els.btnUpdateNotes.disabled = true;
    els.updateProgress.classList.remove("hidden");
    els.updateProgressBar.style.width = "0%";

    let downloaded = 0;
    let total = 0;

    try {
        await pendingUpdate.downloadAndInstall((event) => {
            if (event.event === "Started") {
                total = event.data.contentLength ?? 0;
                els.updateStatus.textContent = "Téléchargement…";
            } else if (event.event === "Progress") {
                downloaded += event.data.chunkLength;
                if (total > 0) {
                    const percent = Math.min(100, Math.round((downloaded / total) * 100));
                    els.updateProgressBar.style.width = `${percent}%`;
                    els.updateStatus.textContent = `Téléchargement… ${percent} %`;
                }
            } else if (event.event === "Finished") {
                els.updateProgressBar.style.width = "100%";
                els.updateStatus.textContent = "Installation… l'application va redémarrer.";
            }
        });

        await relaunch();
    } catch (err) {
        console.error("Mise à jour impossible", err);
        updating = false;
        els.btnUpdateInstall.disabled = false;
        els.btnUpdateNotes.disabled = false;
        els.updateProgress.classList.add("hidden");
        els.updateStatus.textContent = "La mise à jour a échoué. Réessayez, ou téléchargez-la depuis GitHub.";
    }
}

function openUpdateNotes() {
    const version = pendingUpdate?.version;
    openUrl(version ? `${RELEASES_URL}/tag/v${version}` : RELEASES_URL);
}

/* ================= Préférences ================= */

function mergePrefs(saved) {
    return {
        ...DEFAULT_PREFS,
        ...(saved ?? {}),
        sound: { ...DEFAULT_PREFS.sound, ...(saved?.sound ?? {}) },
    };
}

async function savePrefs() {
    await store.set("prefs", prefs);
}

/* ================= Thème ================= */

const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");

// Clair, sombre ou celui du système. Copié dans localStorage pour être appliqué avant le premier affichage (index.html).
function applyTheme() {
    const theme = ["light", "dark", "system"].includes(prefs.theme) ? prefs.theme : "system";
    const dark = theme === "dark" || (theme === "system" && darkMedia.matches);
    document.documentElement.classList.toggle("dark", dark);

    els.themeButtons.forEach((btn) => {
        btn.setAttribute("aria-checked", String(btn.dataset.theme === theme));
    });

    try {
        localStorage.setItem("theme", theme);
    } catch {
        // stockage indisponible : le thème sera appliqué un peu plus tard au prochain lancement
    }
}

function applyPrefsToUi() {
    applyTheme();

    els.modeRadios.forEach((radio) => {
        radio.checked = radio.value === prefs.mode;
    });

    els.cornerGroup.classList.toggle("hidden", prefs.mode !== "custom");
    els.windowsSoundHint.classList.toggle("hidden", prefs.mode !== "windows");

    els.cornerButtons.forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.corner === prefs.corner);
    });

    els.soundSourceRadios.forEach((radio) => {
        radio.checked = radio.value === prefs.sound.source;
        if (radio.value === "custom") radio.disabled = !prefs.sound.customName;
    });

    els.soundFileName.textContent = prefs.sound.customName ?? "aucun";
    els.soundVolume.value = String(prefs.sound.volume);
    els.soundVolumeValue.textContent = `${prefs.sound.volume} %`;
    els.soundMuted.checked = prefs.sound.muted;

    els.btnMute.innerHTML = prefs.sound.muted ? ICONS.muted : ICONS.volume;
    els.btnMute.title = prefs.sound.muted ? "Réactiver le son" : "Couper le son";
    els.btnMute.classList.toggle("muted-on", prefs.sound.muted);
}

async function setMuted(muted) {
    prefs.sound.muted = muted;
    applyPrefsToUi();
    await savePrefs();
    invoke("set_tray_muted", { muted }).catch((err) => console.error("set_tray_muted", err));
}

/* ================= Son ================= */

async function loadCustomSound() {
    if (customSoundUrl) {
        URL.revokeObjectURL(customSoundUrl);
        customSoundUrl = null;
    }

    if (prefs.sound.source !== "custom" || !prefs.sound.customName) return;

    try {
        const buffer = await invoke("read_sound");
        const isOgg = prefs.sound.customName.toLowerCase().endsWith(".ogg");
        const blob = new Blob([buffer], { type: isOgg ? "audio/ogg" : "audio/wav" });
        customSoundUrl = URL.createObjectURL(blob);
    } catch (err) {
        console.error("Son personnalisé introuvable, retour au son par défaut", err);
        prefs.sound.source = "default";
        prefs.sound.customName = null;
        applyPrefsToUi();
        await savePrefs();
    }
}

function playSound({ force = false } = {}) {
    if (prefs.sound.muted || prefs.sound.volume <= 0) return;

    const now = Date.now();
    if (!force && now - lastSoundAt < SOUND_MIN_INTERVAL_MS) return;
    lastSoundAt = now;

    const src = prefs.sound.source === "custom" && customSoundUrl ? customSoundUrl : DEFAULT_SOUND_URL;
    const audio = new Audio(src);
    audio.volume = prefs.sound.volume / 100;
    audio.play().catch((err) => console.error("Lecture du son impossible", err));
}

async function chooseSoundFile() {
    els.soundError.classList.add("hidden");

    const path = await openFileDialog({
        multiple: false,
        directory: false,
        filters: [{ name: "Son (.ogg, .wav)", extensions: ["ogg", "wav"] }],
    });

    if (!path || Array.isArray(path)) return;

    try {
        const name = await invoke("import_sound", { path });
        prefs.sound.source = "custom";
        prefs.sound.customName = name;
        await savePrefs();
        await loadCustomSound();
        applyPrefsToUi();
        playSound({ force: true });
    } catch (err) {
        els.soundError.textContent = String(err);
        els.soundError.classList.remove("hidden");
    }
}

/* ================= Historique ================= */

function isSameDay(a, b) {
    return a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
}

function dayKey(timestamp) {
    const d = new Date(timestamp);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(timestamp) {
    const date = new Date(timestamp);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);

    if (isSameDay(date, today)) return "Aujourd'hui";
    if (isSameDay(date, yesterday)) return "Hier";

    const label = date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    return label.charAt(0).toUpperCase() + label.slice(1);
}

async function loadHistory() {
    try {
        historyItems = await invoke("history_list");
    } catch (err) {
        console.error("history_list", err);
        historyItems = [];
    }

    renderHistory();
}

function timeAgo(timestamp) {
    const minutes = Math.floor((Date.now() - timestamp) / 60000);

    if (minutes < 1) return "À l'instant";
    if (minutes < 60) return `Il y a ${minutes} minute${minutes > 1 ? "s" : ""}`;

    const hours = Math.floor(minutes / 60);
    if (hours < 24 && isSameDay(new Date(timestamp), new Date())) {
        return `Il y a ${hours} heure${hours > 1 ? "s" : ""}`;
    }

    return `À ${new Date(timestamp).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}

function renderStats() {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

    els.statToday.textContent = String(historyItems.filter((item) => item.at >= startOfToday).length);
    els.statWeek.textContent = String(historyItems.filter((item) => item.at >= weekAgo).length);
    els.feedCount.textContent = String(historyItems.length);
}

function buildFeedItem(item) {
    const type = NOTIFICATION_TYPES.includes(item.type) ? item.type : "info";

    const row = document.createElement("div");
    row.className = `feed-item type-${type}`;

    const icon = document.createElement("span");
    icon.className = "feed-icon";
    icon.innerHTML = ICONS[type];

    const body = document.createElement("div");
    body.className = "feed-body";

    const meta = document.createElement("span");
    meta.className = "feed-meta";
    meta.textContent = item.title || "Halles des Douze";

    // textContent uniquement : le message n'est jamais interprété comme du HTML
    const message = document.createElement("span");
    message.className = "feed-msg";
    message.textContent = item.message;

    const time = document.createElement("span");
    time.className = "feed-time";
    time.textContent = timeAgo(item.at);

    body.append(meta, message, time);
    row.append(icon, body);

    if (item.url) {
        row.classList.add("clickable");
        row.title = "Ouvrir sur le site";
        row.onclick = () => openUrl(absoluteUrl(item.url));
    }

    return row;
}

function renderHistory() {
    const cutoff = Date.now() - HISTORY_RETENTION_MS;
    historyItems = historyItems.filter((item) => item.at >= cutoff);

    const total = historyItems.length;
    els.historyCount.textContent = total === 0
        ? "Conservées 10 jours sur ce PC"
        : `${total} notification${total > 1 ? "s" : ""} sur 10 jours`;
    els.btnClearHistory.disabled = total === 0;

    renderStats();
    els.history.replaceChildren();

    if (total === 0) {
        const empty = document.createElement("p");
        empty.className = "feed-empty";
        empty.textContent = "Aucune notification reçue pour le moment. Elles apparaîtront ici dès leur arrivée.";
        els.history.appendChild(empty);
        return;
    }

    // historyItems est trié du plus récent au plus ancien
    const groups = new Map();
    for (const item of historyItems) {
        const key = dayKey(item.at);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }

    for (const items of groups.values()) {
        const day = document.createElement("div");
        day.className = "feed-day";
        day.textContent = dayLabel(items[0].at);

        const count = document.createElement("span");
        count.textContent = String(items.length);
        day.appendChild(count);

        els.history.appendChild(day);
        items.forEach((item) => els.history.appendChild(buildFeedItem(item)));
    }
}

async function clearHistory() {
    try {
        await invoke("history_clear");
        historyItems = [];
        renderHistory();
    } catch (err) {
        console.error("history_clear", err);
    }
}

/* ================= Affichage des notifications ================= */

async function ensureWindowsPermission() {
    if (!(await isPermissionGranted())) {
        await requestPermission();
    }
}

function displayNotification(item) {
    if (prefs.mode === "windows") {
        sendNotification({ title: item.title || "Halles des Douze", body: item.message });
        return;
    }

    emitTo("overlay", "overlay:notify", {
        notification: item,
        corner: prefs.corner,
        siteUrl: SITE_URL,
    }).catch((err) => console.error("overlay:notify", err));
}

/** Affichage immédiat, comme le bouton de test (l'overlay limite lui-même à 4 cartes) */
function showNow(item) {
    playSound(); // limité à un son toutes les 0,8 s en cas de rafale
    displayNotification(item);
}

function handleNotification(payload) {
    const notification = payload?.notification;
    if (!notification?.message) return;

    const entry = {
        id: randomHex(8),
        at: Date.now(),
        title: notification.title ?? null,
        message: String(notification.message),
        url: notification.url ?? null,
        type: notification.type ?? "info",
    };

    // L'historique garde tout, même quand le site s'en charge
    historyItems.unshift(entry);
    invoke("history_add", { entry }).catch((err) => console.error("history_add", err));
    renderHistory();

    // L'appli lancée notifie toujours, même si le site est affiché à l'écran
    showNow(entry);
}

function sendTestNotification() {
    const type = NOTIFICATION_TYPES[Math.floor(Math.random() * NOTIFICATION_TYPES.length)];

    playSound({ force: true });
    displayNotification({
        title: "Halles des Douze",
        message: prefs.mode === "custom"
            ? `Notification de test (${type}) : voici où elles s'afficheront.`
            : `Notification de test (${type}).`,
        url: null,
        type,
    });
}

/** Fenêtre fermée avec la croix : on prévient que l'appli continue de tourner */
function notifyStillRunning() {
    displayNotification({
        title: "Halles des Douze tourne toujours",
        message: "L'application est réduite dans la zone de notification, près de l'horloge. Faites un clic droit sur son icône puis « Quitter » pour la fermer.",
        url: null,
        type: "info",
    });
}

/* ================= API ================= */

/** Renvoie les infos utilisateur, "unauthorized", ou null en cas d'erreur réseau */
async function fetchMe(token) {
    try {
        const response = await fetch(`${SITE_URL}/api/desktop/me`, {
            headers: { Authorization: `Bearer ${token}` },
        });

        if (response.status === 401) return "unauthorized";

        if (!response.ok) {
            console.error(`GET /api/desktop/me : HTTP ${response.status}`);
            return null;
        }

        return await response.json();
    } catch (err) {
        console.error("GET /api/desktop/me : erreur réseau", err);
        return null;
    }
}

/* ================= Liaison du compte ================= */

function showLogin(message = null) {
    clearInterval(pollTimer);
    els.loginError.textContent = message ?? "";
    els.loginError.classList.toggle("hidden", !message);
    showScreen("login");
}

async function startLinking() {
    const token = randomHex(32);
    const hash = await sha256Hex(token);

    let deviceName = "Application de bureau";
    try {
        deviceName = await invoke("device_name");
    } catch {}

    const url = `${SITE_URL}/mon-compte/app/lier?h=${hash}&name=${encodeURIComponent(deviceName)}`;

    els.linkCode.textContent = formatCode(hash);
    els.linkStatus.textContent = "En attente de validation…";
    els.linkStatus.classList.remove("error");
    els.btnReopen.onclick = () => openUrl(url);
    showScreen("linking");

    await openUrl(url);

    const startedAt = Date.now();
    let networkErrors = 0;
    clearInterval(pollTimer);

    pollTimer = setInterval(async () => {
        if (Date.now() - startedAt > LINK_TIMEOUT_MS) {
            showLogin("Le délai est dépassé, recommencez la connexion.");
            return;
        }

        const me = await fetchMe(token);

        // Erreur réseau répétée : on le dit au lieu d'attendre sans fin
        if (me === null) {
            networkErrors += 1;

            if (networkErrors >= LINK_NETWORK_ERRORS_BEFORE_WARNING) {
                els.linkStatus.textContent = `Impossible de joindre ${SITE_URL}. Nouvelle tentative…`;
                els.linkStatus.classList.add("error");
            }
            return;
        }

        if (networkErrors > 0) {
            networkErrors = 0;
            els.linkStatus.textContent = "En attente de validation…";
            els.linkStatus.classList.remove("error");
        }

        if (me !== "unauthorized") {
            clearInterval(pollTimer);
            await store.set("token", token);
            await store.set("user", me.user);
            await showConnected(me.user);
            connect(token);
        }
    }, LINK_POLL_MS);
}

async function logout({ revoke = true, message = null } = {}) {
    const token = await store.get("token");

    if (revoke && token) {
        await fetch(`${SITE_URL}/api/desktop/me`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
        }).catch(() => {});
    }

    socket?.removeAllListeners();
    socket?.disconnect();
    socket = null;

    await store.delete("token");
    await store.delete("user");

    showLogin(message);
}

/* ================= Écran connecté ================= */

async function showConnected(user) {
    els.userName.textContent = user?.username ?? "";
    els.avatar.src = absoluteUrl(user?.avatar ?? "/images/no-avatar.png");
    setBanner(user?.banner);
    setStatus("connecting");
    showScreen("connected");
    renderHistory();

    if (prefs.mode === "windows") {
        await ensureWindowsPermission();
    }
}

/** Bannière du profil ; repli sur la bannière par défaut, puis sur un dégradé si rien ne charge */
function setBanner(banner) {
    const fallback = absoluteUrl(DEFAULT_BANNER_PATH);
    const src = banner ? absoluteUrl(banner) : fallback;

    els.banner.style.display = "";
    els.banner.onerror = () => {
        if (els.banner.src !== fallback) {
            els.banner.src = fallback;
        } else {
            els.banner.style.display = "none";
        }
    };
    els.banner.src = src;
}

/* ================= Socket.IO ================= */

function connect(token) {
    socket?.removeAllListeners();
    socket?.disconnect();

    socket = io(SOCKET_URL, {
        path: SOCKET_PATH,
        transports: ["websocket"],
        auth: { deviceToken: token },
        reconnection: true,
        reconnectionDelay: 2000,
        reconnectionDelayMax: 30000,
    });

    socket.on("connect", () => setStatus("online"));

    socket.on("disconnect", async (reason) => {
        setStatus("offline");

        // Déconnexion forcée par le serveur (appareil révoqué depuis le site ?)
        if (reason === "io server disconnect") {
            const me = await fetchMe(token);

            if (me === "unauthorized") {
                await logout({ revoke: false, message: "Cet appareil a été déconnecté depuis le site." });
                return;
            }

            setTimeout(() => socket?.connect(), 5000);
        }
    });

    socket.on("connect_error", async (err) => {
        setStatus("offline");

        // Erreur renvoyée par le middleware : pas de reconnexion automatique
        if (err.message === "unauthorized") {
            await logout({ revoke: false, message: "Cet appareil a été déconnecté depuis le site." });
            return;
        }

        if (err.message === "server_error") {
            setTimeout(() => socket?.connect(), 10000);
        }
    });


    socket.on("me.notification", handleNotification);
}

/* ================= Écouteurs de l'interface ================= */

function bindUi() {
    els.btnLink.onclick = startLinking;
    els.btnCancel.onclick = () => showLogin();
    els.btnLogout.onclick = () => logout();
    els.btnTest.onclick = sendTestNotification;
    els.btnClearHistory.onclick = clearHistory;
    els.btnMute.onclick = () => setMuted(!prefs.sound.muted);
    els.btnVersion.onclick = openChangelog;
    els.btnUpdateInstall.onclick = installUpdate;
    els.btnUpdateNotes.onclick = openUpdateNotes;
    els.btnCheckUpdate.onclick = () => checkForUpdate({ manual: true });

    els.changelogModal.querySelectorAll("[data-close]").forEach((el) => {
        el.onclick = closeChangelog;
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !els.changelogModal.classList.contains("hidden")) {
            closeChangelog();
        }
    });


    els.autostart.onchange = async () => {
        try {
            if (els.autostart.checked) await enable();
            else await disable();
        } catch {
            els.autostart.checked = !els.autostart.checked;
        }
    };

    els.themeButtons.forEach((btn) => {
        btn.onclick = async () => {
            prefs.theme = btn.dataset.theme;
            applyTheme();
            await savePrefs();
        };
    });

    // Thème « Système » : suit le changement clair / sombre de Windows ou macOS en direct
    darkMedia.addEventListener("change", () => {
        if (prefs.theme === "system") applyTheme();
    });

    els.modeRadios.forEach((radio) => {
        radio.onchange = async () => {
            if (!radio.checked) return;
            prefs.mode = radio.value;
            applyPrefsToUi();
            await savePrefs();
            if (prefs.mode === "windows") await ensureWindowsPermission();
        };
    });

    els.cornerButtons.forEach((btn) => {
        btn.onclick = async () => {
            prefs.corner = btn.dataset.corner;
            applyPrefsToUi();
            await savePrefs();
            emitTo("overlay", "overlay:layout", { corner: prefs.corner }).catch(() => {});
            sendTestNotification();
        };
    });

    els.soundSourceRadios.forEach((radio) => {
        radio.onchange = async () => {
            if (!radio.checked) return;
            prefs.sound.source = radio.value;
            await savePrefs();
            await loadCustomSound();
            applyPrefsToUi();
            playSound({ force: true });
        };
    });

    els.btnChooseSound.onclick = chooseSoundFile;

    els.soundVolume.oninput = () => {
        prefs.sound.volume = Number(els.soundVolume.value);
        els.soundVolumeValue.textContent = `${prefs.sound.volume} %`;
    };

    els.soundVolume.onchange = async () => {
        await savePrefs();
        playSound({ force: true });
    };

    els.soundMuted.onchange = () => setMuted(els.soundMuted.checked);

    // Clic sur « Couper le son » dans le menu de l'icône
    listen("tray:mute-toggle", () => setMuted(!prefs.sound.muted));

    // Croix de la fenêtre : l'appli est réduite, pas quittée
    listen("app:hidden", notifyStillRunning);
}

/* ================= Démarrage ================= */

async function init() {
    store = await load("settings.json", { defaults: {}, autoSave: true });

    prefs = mergePrefs(await store.get("prefs"));
    applyPrefsToUi();
    invoke("set_tray_muted", { muted: prefs.sound.muted }).catch(() => {});
    await loadCustomSound();

    bindUi();
    initVersion();
    loadHistory();

    // Rafraîchit les « Il y a X minutes » du flux
    setInterval(renderHistory, 60 * 1000);

    // Mises à jour : un premier contrôle peu après le démarrage, puis toutes les 6 heures
    setTimeout(checkForUpdate, UPDATE_FIRST_CHECK_DELAY_MS);
    setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);

    els.autostart.checked = await isEnabled().catch(() => false);

    const token = await store.get("token");

    if (!token) {
        showLogin();
        return;
    }

    const me = await fetchMe(token);

    if (me === "unauthorized") {
        await logout({ revoke: false, message: "Votre session a expiré, reconnectez l'appareil." });
        return;
    }

    // me === null : pas encore de réseau (démarrage du PC) → on affiche le dernier utilisateur connu
    const user = me?.user ?? (await store.get("user"));
    if (me?.user) await store.set("user", me.user);

    await showConnected(user);
    connect(token);
}

init();