import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import Hls from "hls.js";

import {
  getPlaybackInfo,
  getDownloadUrl,
  startHlsPlayback,
  deleteHlsSession,
  isCloudId,
  resolveCloudUrl,
  resolveMediaUrl,
  uploadVideoSubtitle,
  deleteVideoSubtitle,
  saveCloudWatchProgress,
} from "../services/api";

function getSeriesKey(video) {
  if (!video) return "";
  if (video.seriesTitle && video.seriesTitle.trim()) return video.seriesTitle.trim();
  const base = String(video.title || "").replace(/\.[^.]+$/, "");
  const epMatch = base.match(/^(.*?)[.\s_-]+[Ss](\d{1,2})[Ee](\d{1,3})\b/) ||
    base.match(/^(.*?)[.\s_-]+(\d{1,2})x(\d{1,2})\b/);
  if (epMatch) {
    return epMatch[1].replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  }
  return base
    .replace(/\bS\d{1,2}E\d{1,3}\b.*$/i, "")
    .replace(/\bSeason\s+\d+.*$/i, "")
    .trim();
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit >= 2 ? 2 : 0)} ${units[unit]}`;
}

const STANDARD_TIERS = [2160, 1440, 1080, 720, 480, 360, 240, 144];

function formatTierLabel(tierHeight) {
  if (!tierHeight) return "Auto";
  return tierHeight >= 2160 ? "4K" : `${tierHeight}p`;
}

function getTierHeight(width, height) {
  if (!width || !height) return 0;
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);
  if (longSide >= 3800 || shortSide >= 2160) return 2160;
  if (longSide >= 2500 || shortSide >= 1440) return 1440;
  if (longSide >= 1900 || shortSide >= 1080) return 1080;
  if (longSide >= 1260 || shortSide >= 720) return 720;
  if (longSide >= 840 || shortSide >= 480) return 480;
  if (longSide >= 620 || shortSide >= 360) return 360;
  if (longSide >= 400 || shortSide >= 240) return 240;
  return 144;
}

function getResolutionLabel(width, height) {
  const tier = getTierHeight(width, height);
  return tier ? formatTierLabel(tier) : "Auto";
}

function buildTierLadder(sourceTierHeight) {
  if (!sourceTierHeight) return [];
  return [sourceTierHeight, ...STANDARD_TIERS.filter((t) => t < sourceTierHeight)];
}

function pickInitialAutoTier(ladder) {
  if (!Array.isArray(ladder) || ladder.length === 0) return 0;
  const highest = ladder[0];
  const conn = typeof navigator !== "undefined" ? navigator.connection || navigator.mozConnection || navigator.webkitConnection : null;
  if (!conn) return highest;
  const downlink = Number(conn.downlink || 0);
  const eff = conn.effectiveType || "";
  let cap = highest;
  if (eff === "slow-2g" || eff === "2g" || (downlink > 0 && downlink < 0.7)) {
    cap = 240;
  } else if (eff === "3g" || (downlink > 0 && downlink < 1.8)) {
    cap = 360;
  }
  if (cap >= highest) return highest;
  return ladder.find((t) => t <= cap) || ladder[ladder.length - 1];
}

function parseVttTimestamp(ts) {
  const parts = String(ts).trim().split(":");
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return 0;
}

function formatVttTimestamp(sec) {
  const clamped = Math.max(0, sec);
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = (clamped % 60).toFixed(3).padStart(6, "0");
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${secs}`;
}

function shiftVttText(rawText, offsetSeconds) {
  if (!rawText || !offsetSeconds || offsetSeconds <= 0.1) return rawText;
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  const cueRe = /^((?:\d{2,}:)?\d{2}:\d{2}\.\d{3})\s+-->\s+((?:\d{2,}:)?\d{2}:\d{2}\.\d{3})(.*)$/;

  let skipCue = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(cueRe);
    if (m) {
      const start = parseVttTimestamp(m[1]) - offsetSeconds;
      const end = parseVttTimestamp(m[2]) - offsetSeconds;
      if (end <= 0) {
        skipCue = true;
        if (
          out.length > 0 &&
          out[out.length - 1].trim() !== "" &&
          !out[out.length - 1].startsWith("WEBVTT")
        ) {
          out.pop();
        }
        continue;
      }
      skipCue = false;
      out.push(`${formatVttTimestamp(Math.max(0, start))} --> ${formatVttTimestamp(end)}${m[3] || ""}`);
      continue;
    }
    if (skipCue) {
      if (line.trim() === "") skipCue = false;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function formatLanguageName(code) {
  if (!code || code === "und" || code === "unknown") return "";
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "language" });
    return dn.of(code) || code.toUpperCase();
  } catch {
    return String(code).toUpperCase();
  }
}

function formatAudioLabel(track, index) {
  const langName = formatLanguageName(track.language);
  const title = (track.title || "").trim();
  const base =
    title && langName && !title.toLowerCase().includes(langName.toLowerCase())
      ? `${langName} · ${title}`
      : title || langName || `Audio ${index + 1}`;
  return track.codec && track.codec !== "audio" ? `${base} (${track.codec})` : base;
}

function formatSubtitleLabel(track, index) {
  const langName = formatLanguageName(track.language);
  const title = (track.label || track.name || "").trim();
  if (title && langName && !title.toLowerCase().includes(langName.toLowerCase())) {
    return `${title} (${langName})`;
  }
  return title || langName || `Subtitle ${index + 1}`;
}

const SPEED_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

const SUBTITLE_SIZES = [
  { id: "sm", label: "Small" },
  { id: "md", label: "Normal" },
  { id: "lg", label: "Large" },
  { id: "xl", label: "XL" },
];

function decodeCueEntities(text) {
  return String(text || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function renderCueInlineNodes(line, keyPrefix) {
  const tokenRe = /(<\/?(?:i|b|u)\b[^>]*>|<[^>]+>)/gi;
  const parts = line.split(tokenRe);
  const stack = [];
  const output = [];
  let keyIdx = 0;

  parts.forEach((part) => {
    if (!part) return;
    const openMatch = part.match(/^<(i|b|u)\b[^>]*>$/i);
    if (openMatch) {
      stack.push(openMatch[1].toLowerCase());
      return;
    }
    const closeMatch = part.match(/^<\/(i|b|u)\s*>$/i);
    if (closeMatch) {
      const idx = stack.lastIndexOf(closeMatch[1].toLowerCase());
      if (idx >= 0) stack.splice(idx, 1);
      return;
    }
    if (part.startsWith("<") && part.endsWith(">")) {
      return;
    }
    let node = decodeCueEntities(part);
    for (let s = stack.length - 1; s >= 0; s--) {
      const tag = stack[s];
      if (tag === "i") node = <em key={`${keyPrefix}-i-${keyIdx++}`}>{node}</em>;
      else if (tag === "b") node = <strong key={`${keyPrefix}-b-${keyIdx++}`}>{node}</strong>;
      else if (tag === "u") node = <u key={`${keyPrefix}-u-${keyIdx++}`}>{node}</u>;
    }
    output.push(<span key={`${keyPrefix}-t-${keyIdx++}`}>{node}</span>);
  });

  return output;
}

function renderCueLines(rawText) {
  const cleaned = String(rawText || "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .trim();
  if (!cleaned) return null;
  const lines = cleaned.split("\n");
  return lines.map((line, idx) => (
    <span key={idx}>
      {idx > 0 && <br />}
      {renderCueInlineNodes(line, `l${idx}`)}
    </span>
  ));
}

const PICTURE_PRESETS = [
  { id: "normal", label: "Standard" },
  { id: "cinema", label: "Cinema" },
  { id: "vivid", label: "Vivid" },
  { id: "night", label: "Night" },
];

const SLEEP_OPTIONS = [
  { id: "off", label: "Off", minutes: 0 },
  { id: "15", label: "15 min", minutes: 15 },
  { id: "30", label: "30 min", minutes: 30 },
  { id: "60", label: "60 min", minutes: 60 },
  { id: "end", label: "End of video", minutes: -1 },
];

function Icon({ name }) {
  switch (name) {
    case "play":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 5.2v13.6c0 .8.9 1.3 1.6.9l10.6-6.8c.6-.4.6-1.4 0-1.8L8.6 4.3C7.9 3.9 7 4.4 7 5.2z" fill="currentColor" />
        </svg>
      );
    case "pause":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
          <rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
        </svg>
      );
    case "volume":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9.5h4l5-4v13l-5-4H4z" fill="currentColor" />
          <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case "mute":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9.5h4l5-4v13l-5-4H4z" fill="currentColor" />
          <path d="M16.5 9.5l4 5M20.5 9.5l-4 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case "fullscreen":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "exitFullscreen":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 4v5H4M15 4v5h5M15 20v-5h5M9 20v-5H4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "pip":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
          <rect x="12" y="11" width="7" height="5" rx="1" fill="currentColor" />
        </svg>
      );
    case "settings":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "lock":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case "theater":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M3 15h18" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      );
    case "next":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 5.5v13l10-6.5-10-6.5zM18 5v14" fill="currentColor" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "prev":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19 5.5v13L9 12l10-6.5zM6 5v14" fill="currentColor" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "share":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="18" cy="5" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="6" cy="12" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="18" cy="19" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M8.3 10.8l7.4-4.5M8.3 13.2l7.4 4.5" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      );
    case "cc":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M10.5 10.2a2.2 2.2 0 1 0 0 3.6M16.5 10.2a2.2 2.2 0 1 0 0 3.6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );
    case "download":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M4 19h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return null;
  }
}

function VideoPlayer({ videos = [], isOwner = false, onProgressSync }) {
  const { id } = useParams();
  const navigate = useNavigate();

  const videoMeta = useMemo(
    () => videos.find((v) => v.id === id),
    [videos, id]
  );

  const playlist = useMemo(() => {
    if (videoMeta?.category === "Series") {
      const targetKey = getSeriesKey(videoMeta).toLowerCase();
      if (targetKey) {
        return videos
          .filter(
            (v) =>
              v.category === "Series" &&
              getSeriesKey(v).toLowerCase() === targetKey
          )
          .sort((a, b) => {
            const sa = Number(a.seasonNumber || 1);
            const sb = Number(b.seasonNumber || 1);
            if (sa !== sb) return sa - sb;
            const ea = Number(a.episodeNumber || 0);
            const eb = Number(b.episodeNumber || 0);
            if (ea !== eb) return ea - eb;
            return (a.title || "").localeCompare(b.title || "");
          });
      }
    }
    return videos;
  }, [videos, videoMeta]);

  const currentIndex = useMemo(
    () => playlist.findIndex((v) => v.id === id),
    [playlist, id]
  );
  const prevVideo = currentIndex > 0 ? playlist[currentIndex - 1] : null;
  const nextVideo =
    currentIndex >= 0 && currentIndex < playlist.length - 1
      ? playlist[currentIndex + 1]
      : null;

  const videoMetaRef = useRef(videoMeta);
  const isOwnerRef = useRef(isOwner);
  const onProgressSyncRef = useRef(onProgressSync);
  const lastCloudSyncAtRef = useRef(0);
  useEffect(() => {
    videoMetaRef.current = videoMeta;
  }, [videoMeta]);
  useEffect(() => {
    isOwnerRef.current = isOwner;
  }, [isOwner]);
  useEffect(() => {
    onProgressSyncRef.current = onProgressSync;
  }, [onProgressSync]);

  const videoRef = useRef(null);
  const altAudioRef = useRef(null);
  const hlsRef = useRef(null);
  const containerRef = useRef(null);
  const subInputRef = useRef(null);
  const hideTimerRef = useRef(null);
  const tapTimerRef = useRef(null);
  const lastTapRef = useRef({ time: 0, side: null });
  const lastTouchEndAtRef = useRef(0);
  const feedbackTimerRef = useRef(null);
  const resumeAppliedRef = useRef(false);
  const subtitleBlobUrlsRef = useRef([]);
  const usingAltAudioRef = useRef(false);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const lastActiveSubtitleRef = useRef("");
  const speedRef = useRef(1);
  const sourceSizeRef = useRef({ width: 0, height: 0 });
  const fullDurationRef = useRef(0);
  const qualitySelectionRef = useRef("auto");
  const activeTierHeightRef = useRef(0);
  const hlsStartOffsetRef = useRef(0);
  const rawBufferedEndRef = useRef(0);
  const realCurrentTimeRef = useRef(0);
  const activeHlsSessionRef = useRef({ id: null, isCloud: false });
  const switchTokenRef = useRef(0);
  const playbackInfoRef = useRef(null);
  const activeAudioRef = useRef("default");
  const cloudAudioTracksRef = useRef([]);
  const stallTimestampsRef = useRef([]);
  const stallTimerRef = useRef(null);
  const smoothSinceRef = useRef(0);
  const lastQualitySwitchAtRef = useRef(0);
  const switchingQualityRef = useRef(false);
  const streamRecoveryAttemptsRef = useRef(0);
  const recoveringStreamRef = useRef(false);
  const switchStreamRef = useRef(null);

  const [status, setStatus] = useState("Loading video...");
  const [error, setError] = useState("");
  const [playbackMode, setPlaybackMode] = useState("");

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [fullDuration, setFullDuration] = useState(0);
  const [hlsStartOffset, setHlsStartOffset] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [fitMode, setFitMode] = useState("contain");
  const [picturePreset, setPicturePreset] = useState("normal");
  const [theaterMode, setTheaterMode] = useState(false);
  const [controlsLocked, setControlsLocked] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);

  // Menus & overlays
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("main");
  const [showStats, setShowStats] = useState(false);
  const [feedbackToast, setFeedbackToast] = useState("");
  const [resumedFrom, setResumedFrom] = useState(0);

  // Resolution / Quality state
  const [sourceSize, setSourceSize] = useState({ width: 0, height: 0 });
  const [nativeSize, setNativeSize] = useState({ width: 0, height: 0 });
  const [hlsLevels, setHlsLevels] = useState([]);
  const [selectedLevel, setSelectedLevel] = useState(-1); // -1 = Auto
  const [qualitySelection, setQualitySelection] = useState("auto"); // "auto" or tier height (e.g. 1080, 720, ..., 144)
  const [activeTierHeight, setActiveTierHeight] = useState(0);

  // Sleep timer state
  const [sleepOption, setSleepOption] = useState("off");
  const [sleepRemainingSec, setSleepRemainingSec] = useState(0);

  // Audio & Subtitle track state
  const [cloudSubtitles, setCloudSubtitles] = useState([]);
  const [hlsSubtitles, setHlsSubtitles] = useState([]);
  const [activeSubtitle, setActiveSubtitle] = useState("off");
  const [activeCues, setActiveCues] = useState([]);
  const [subtitleSize, setSubtitleSize] = useState(
    () => localStorage.getItem("mediavault_subtitle_size") || "md"
  );
  const [subUploading, setSubUploading] = useState(false);
  const nativeVideoFullscreenRef = useRef(false);

  const [cloudAudioTracks, setCloudAudioTracks] = useState([]);
  const [hlsAudioTracks, setHlsAudioTracks] = useState([]);
  const [nativeAudioTracks, setNativeAudioTracks] = useState([]);
  const [activeAudio, setActiveAudio] = useState("default");
  const [altAudioSrc, setAltAudioSrc] = useState("");
  const [audioLoading, setAudioLoading] = useState(false);

  // Hover scrub preview
  const [hoverSeek, setHoverSeek] = useState(null);

  const pipSupported =
    typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled);

  const showToast = useCallback((label) => {
    setFeedbackToast(label);
    clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => setFeedbackToast(""), 1100);
  }, []);

  const scheduleHide = useCallback(
    (isPlayingNow) => {
      clearTimeout(hideTimerRef.current);
      if (isPlayingNow && !settingsOpen) {
        hideTimerRef.current = setTimeout(() => {
          setShowControls(false);
          setSettingsOpen(false);
          setSettingsTab("main");
        }, 3200);
      }
    },
    [settingsOpen]
  );

  const resetHideTimer = useCallback(() => {
    setShowControls(true);
    const isPlayingNow = Boolean(videoRef.current && !videoRef.current.paused);
    scheduleHide(isPlayingNow);
  }, [scheduleHide]);

  const togglePlay = useCallback(() => {
    if (controlsLocked) {
      resetHideTimer();
      return;
    }
    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      video.play().catch(console.error);
      scheduleHide(true);
    } else {
      video.pause();
      setShowControls(true);
      clearTimeout(hideTimerRef.current);
    }
  }, [controlsLocked, resetHideTimer, scheduleHide]);

  const seekTo = useCallback(
    (targetTime) => {
      const video = videoRef.current;
      if (!video) return;
      setResumedFrom(0);
      const totalDur = fullDurationRef.current || video.duration || 0;
      const clamped = Math.max(
        0,
        totalDur > 0 ? Math.min(totalDur, targetTime) : Math.max(0, targetTime)
      );

      if (activeHlsSessionRef.current.id) {
        const offset = hlsStartOffsetRef.current;
        const maxReachable = offset + rawBufferedEndRef.current + 1.5;
        if (clamped >= offset && clamped <= maxReachable) {
          video.currentTime = Math.max(0, clamped - offset);
        } else if (switchStreamRef.current) {
          realCurrentTimeRef.current = clamped;
          setCurrentTime(clamped);
          switchStreamRef.current({
            targetTier: activeTierHeightRef.current,
            startTime: clamped,
            autoPlay: true,
          });
        }
      } else {
        video.currentTime = Math.max(0, Math.min(video.duration || clamped, clamped));
      }
      resetHideTimer();
    },
    [id, resetHideTimer]
  );

  const seek = useCallback(
    (amount) => {
      if (controlsLocked) return;
      if (!videoRef.current) return;

      seekTo(realCurrentTimeRef.current + amount);
      showToast(amount > 0 ? `+${amount}s` : `${amount}s`);
    },
    [controlsLocked, seekTo, showToast]
  );

  const changeVolume = useCallback((value) => {
    const video = videoRef.current;
    const altAudio = altAudioRef.current;
    const nextVolume = Math.max(0, Math.min(1, Number(value)));
    const nextMuted = nextVolume === 0;
    volumeRef.current = nextVolume;
    mutedRef.current = nextMuted;
    setVolume(nextVolume);
    setMuted(nextMuted);

    if (usingAltAudioRef.current && altAudio) {
      if (video) video.muted = true;
      altAudio.volume = nextVolume;
      altAudio.muted = nextMuted;
    } else if (video) {
      video.volume = nextVolume;
      video.muted = nextMuted;
    }
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    const altAudio = altAudioRef.current;
    const nextMuted = !mutedRef.current;
    mutedRef.current = nextMuted;
    setMuted(nextMuted);

    if (usingAltAudioRef.current && altAudio) {
      if (video) video.muted = true;
      altAudio.muted = nextMuted;
    } else if (video) {
      video.muted = nextMuted;
    }
    showToast(nextMuted ? "Muted" : "Sound on");
    resetHideTimer();
  }, [resetHideTimer, showToast]);

  const changeSpeed = useCallback(
    (value) => {
      const nextSpeed = Number(value);
      speedRef.current = nextSpeed;
      if (videoRef.current) {
        videoRef.current.playbackRate = nextSpeed;
      }
      setSpeed(nextSpeed);
      showToast(`${nextSpeed}x speed`);
      resetHideTimer();
    },
    [resetHideTimer, showToast]
  );

  const changeHlsLevel = useCallback(
    (levelIndex) => {
      setSelectedLevel(levelIndex);
      if (hlsRef.current) {
        hlsRef.current.currentLevel = levelIndex;
      }
      const label =
        levelIndex === -1
          ? "Auto quality"
          : `${hlsLevels[levelIndex]?.height || ""}p`;
      showToast(label);
      resetHideTimer();
    },
    [hlsLevels, resetHideTimer, showToast]
  );

  const selectQualityOption = useCallback(
    (choice) => {
      qualitySelectionRef.current = choice;
      setQualitySelection(choice);
      stallTimestampsRef.current = [];
      clearTimeout(stallTimerRef.current);
      smoothSinceRef.current = Date.now();

      const detectedSourceTier =
        getTierHeight(sourceSizeRef.current.width, sourceSizeRef.current.height) ||
        activeTierHeightRef.current ||
        1080;
      const ladder = buildTierLadder(detectedSourceTier);

      if (choice === "auto") {
        const target = pickInitialAutoTier(ladder);
        showToast("Quality: Auto");
        if (target && target !== activeTierHeightRef.current && switchStreamRef.current) {
          switchStreamRef.current({
            targetTier: target,
            startTime: realCurrentTimeRef.current,
            autoPlay: !videoRef.current?.paused || buffering,
          });
        }
      } else {
        const targetTier = Number(choice);
        showToast(`Quality: ${formatTierLabel(targetTier)}`);
        if (targetTier !== activeTierHeightRef.current && switchStreamRef.current) {
          switchStreamRef.current({
            targetTier,
            startTime: realCurrentTimeRef.current,
            autoPlay: true,
          });
        }
      }
      resetHideTimer();
    },
    [buffering, resetHideTimer, showToast]
  );

  const cycleFitMode = useCallback(() => {
    setFitMode((prev) => {
      const next = prev === "contain" ? "cover" : prev === "cover" ? "fill" : "contain";
      const label = next === "contain" ? "Fit: Standard" : next === "cover" ? "Fit: Zoom Fill" : "Fit: Stretch";
      showToast(label);
      return next;
    });
    resetHideTimer();
  }, [resetHideTimer, showToast]);

  const toggleLoop = useCallback(() => {
    const video = videoRef.current;
    setLoop((prev) => {
      const next = !prev;
      if (video) video.loop = next;
      showToast(next ? "Loop enabled" : "Loop off");
      return next;
    });
    resetHideTimer();
  }, [resetHideTimer, showToast]);

  const handleSelectSleep = useCallback(
    (optionId) => {
      const chosen = SLEEP_OPTIONS.find((opt) => opt.id === optionId);
      setSleepOption(optionId);
      if (!chosen || chosen.minutes <= 0) {
        setSleepRemainingSec(0);
        showToast(optionId === "end" ? "Pause at end of video" : "Sleep timer off");
      } else {
        setSleepRemainingSec(chosen.minutes * 60);
        showToast(`Sleep timer: ${chosen.label}`);
      }
      resetHideTimer();
    },
    [resetHideTimer, showToast]
  );

  const handleShare = useCallback(async () => {
    const url = window.location.href;
    const title = videoMeta?.title || "MediaVault Video";
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        showToast("Link copied");
      }
    } catch {
      // Ignore canceled share dialog
    }
    resetHideTimer();
  }, [resetHideTimer, showToast, videoMeta]);

  const handleDownload = useCallback(() => {
    const url = getDownloadUrl(id);
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = videoMeta?.originalFilename || `${videoMeta?.title || "video"}.mp4`;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast("Starting download...");
    resetHideTimer();
  }, [id, resetHideTimer, showToast, videoMeta]);

  const toggleFullscreen = useCallback(async () => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container) return;

    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      setFullscreen(false);
      return;
    }

    const activeFullscreenEl =
      document.fullscreenElement || document.webkitFullscreenElement;

    try {
      if (activeFullscreenEl) {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
        try {
          window.screen?.orientation?.unlock?.();
        } catch {
          // Ignore unsupported orientation unlock
        }
        return;
      }

      if (container.requestFullscreen) {
        await container.requestFullscreen();
      } else if (container.webkitRequestFullscreen) {
        container.webkitRequestFullscreen();
      } else if (video && typeof video.webkitEnterFullscreen === "function") {
        video.webkitEnterFullscreen();
        return;
      } else {
        setPseudoFullscreen(true);
        setFullscreen(true);
        return;
      }

      if (window.innerWidth <= 768) {
        try {
          await window.screen?.orientation?.lock?.("landscape");
        } catch {
          // Orientation lock is optional
        }
      }
    } catch {
      if (video && typeof video.webkitEnterFullscreen === "function") {
        try {
          video.webkitEnterFullscreen();
          return;
        } catch {
          // Fall back to viewport-fill mode
        }
      }
      setPseudoFullscreen((prev) => {
        const next = !prev;
        setFullscreen(next);
        return next;
      });
    }
  }, [pseudoFullscreen]);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;

    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
      }
    } catch (err) {
      console.error("Picture-in-Picture error:", err);
    }
  }, []);

  const handleTouchSurface = (event) => {
    lastTouchEndAtRef.current = Date.now();

    if (
      event.target.closest(
        ".cinema-controls, .cinema-top-actions, .center-controls, .settings-popover, .lock-pill, .resume-pill, button, input, a"
      )
    ) {
      return;
    }

    if (controlsLocked) {
      setShowControls((prev) => !prev);
      return;
    }

    const rect = containerRef.current?.getBoundingClientRect();
    const clientX = event.changedTouches?.[0]?.clientX;
    const now = Date.now();

    if (rect && typeof clientX === "number") {
      const relX = (clientX - rect.left) / rect.width;
      const side = relX < 0.35 ? "left" : relX > 0.65 ? "right" : "center";

      if (
        side !== "center" &&
        lastTapRef.current.side === side &&
        now - lastTapRef.current.time < 280
      ) {
        clearTimeout(tapTimerRef.current);
        lastTapRef.current = { time: 0, side: null };
        seek(side === "left" ? -10 : 10);
        return;
      }

      lastTapRef.current = { time: now, side };

      if (side === "center") {
        clearTimeout(tapTimerRef.current);
        setShowControls((prev) => {
          const next = !prev;
          if (next) {
            scheduleHide(Boolean(videoRef.current && !videoRef.current.paused));
          } else {
            setSettingsOpen(false);
            setSettingsTab("main");
          }
          return next;
        });
        return;
      }
    }

    clearTimeout(tapTimerRef.current);
    tapTimerRef.current = setTimeout(() => {
      setShowControls((prev) => {
        const next = !prev;
        if (next) {
          scheduleHide(Boolean(videoRef.current && !videoRef.current.paused));
        } else {
          setSettingsOpen(false);
          setSettingsTab("main");
        }
        return next;
      });
    }, 220);
  };

  const fetchVttSubData = useCallback(async (rawUrl, offsetSeconds = 0) => {
    try {
      const res = await fetch(resolveMediaUrl(rawUrl, id));
      if (!res.ok) return null;
      const rawText = await res.text();
      const shifted = shiftVttText(rawText, offsetSeconds);
      const blob = new Blob([shifted], { type: "text/vtt" });
      const blobUrl = URL.createObjectURL(blob);
      subtitleBlobUrlsRef.current.push(blobUrl);
      return { rawText, blobUrl };
    } catch {
      return null;
    }
  }, [id]);

  const readActiveCues = useCallback(() => {
    const video = videoRef.current;
    if (!video || activeSubtitle === "off" || nativeVideoFullscreenRef.current) {
      setActiveCues((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const tracks = video.textTracks;
    if (!tracks || tracks.length === 0) {
      setActiveCues((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const collected = [];
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (t.mode !== "hidden" && t.mode !== "showing") continue;
      const cues = t.activeCues;
      if (!cues) continue;
      for (let j = 0; j < cues.length; j++) {
        const text = String(cues[j]?.text || "").trim();
        if (text && !collected.includes(text)) {
          collected.push(text);
        }
      }
    }

    setActiveCues((prev) => {
      if (prev.length === collected.length && prev.every((v, idx) => v === collected[idx])) {
        return prev;
      }
      return collected;
    });
  }, [activeSubtitle]);

  const syncTextTracks = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current && hlsSubtitles.length > 0) {
      hlsRef.current.subtitleDisplay = false;
      if (String(activeSubtitle).startsWith("hls:")) {
        hlsRef.current.subtitleTrack = Number(String(activeSubtitle).slice(4));
      } else {
        hlsRef.current.subtitleTrack = -1;
      }
    }

    const tracks = video.textTracks;
    if (!tracks) return;
    const activeMode = nativeVideoFullscreenRef.current ? "showing" : "hidden";
    const activeCloudIdx = cloudSubtitles.findIndex((s) => s.id === activeSubtitle);
    const activeHlsObj = String(activeSubtitle).startsWith("hls:")
      ? hlsSubtitles.find((s) => `hls:${s.index}` === activeSubtitle)
      : null;

    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (activeSubtitle === "off") {
        t.mode = "disabled";
      } else if (activeHlsObj) {
        const matchesHls =
          (activeHlsObj.name && t.label === activeHlsObj.name) ||
          (activeHlsObj.lang && t.language === activeHlsObj.lang);
        t.mode = matchesHls ? activeMode : "disabled";
      } else if (hlsSubtitles.length === 0 && tracks.length === cloudSubtitles.length) {
        t.mode = i === activeCloudIdx ? activeMode : "disabled";
      } else {
        const activeSubObj = activeCloudIdx >= 0 ? cloudSubtitles[activeCloudIdx] : null;
        const matches =
          Boolean(activeSubObj) && t.label === (activeSubObj.label || "Subtitles");
        t.mode = matches ? activeMode : "disabled";
      }
    }

    readActiveCues();
  }, [activeSubtitle, cloudSubtitles, hlsSubtitles, readActiveCues]);

  useEffect(() => {
    syncTextTracks();
    const video = videoRef.current;
    const tracks = video?.textTracks;
    if (!tracks) return;

    const attached = [];
    const bindTrackListeners = () => {
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (!attached.includes(t)) {
          t.addEventListener?.("cuechange", readActiveCues);
          attached.push(t);
        }
      }
    };

    const handleTrackChange = () => {
      bindTrackListeners();
      syncTextTracks();
    };

    bindTrackListeners();
    tracks.addEventListener?.("addtrack", handleTrackChange);
    tracks.addEventListener?.("removetrack", handleTrackChange);
    video.addEventListener?.("seeked", readActiveCues);

    return () => {
      tracks.removeEventListener?.("addtrack", handleTrackChange);
      tracks.removeEventListener?.("removetrack", handleTrackChange);
      video.removeEventListener?.("seeked", readActiveCues);
      attached.forEach((t) => t.removeEventListener?.("cuechange", readActiveCues));
    };
  }, [readActiveCues, syncTextTracks]);

  const audioOptions = useMemo(() => {
    if (hlsAudioTracks.length > 0) {
      return hlsAudioTracks.map((t, idx) => ({
        key: `hls:${t.index}`,
        type: "hls",
        index: t.index,
        label: formatAudioLabel({ title: t.name, language: t.lang }, idx),
      }));
    }
    if (nativeAudioTracks.length > 1) {
      return nativeAudioTracks.map((t, idx) => ({
        key: `native:${t.index}`,
        type: "native",
        index: t.index,
        label: formatAudioLabel({ title: t.label, language: t.language }, idx),
      }));
    }
    if (cloudAudioTracks.length > 0) {
      const defaultTrack =
        cloudAudioTracks.find((t) => t.defaultTrack) || cloudAudioTracks[0];
      return cloudAudioTracks.map((t, idx) => ({
        key: `cloud:${t.streamIndex}`,
        type: "cloud",
        streamIndex: t.streamIndex,
        url: t.url,
        isDefault: t.streamIndex === defaultTrack?.streamIndex,
        label: formatAudioLabel(t, idx),
      }));
    }
    return [];
  }, [hlsAudioTracks, nativeAudioTracks, cloudAudioTracks]);

  const subtitleOptions = useMemo(() => {
    const list = [];
    if (hlsSubtitles.length > 0) {
      hlsSubtitles.forEach((s, idx) => {
        list.push({
          key: `hls:${s.index}`,
          type: "hls",
          index: s.index,
          label: formatSubtitleLabel({ label: s.name, language: s.lang }, idx),
          isCloud: false,
        });
      });
    }
    cloudSubtitles.forEach((s, idx) => {
      list.push({
        key: s.id,
        type: "cloud",
        id: s.id,
        label: formatSubtitleLabel(s, idx),
        isCloud: true,
      });
    });
    return list;
  }, [hlsSubtitles, cloudSubtitles, id]);

  const activeAudioLabel = useMemo(() => {
    const found = audioOptions.find((a) => a.key === activeAudio);
    if (found) return found.label;
    return audioOptions[0]?.label || "Default";
  }, [audioOptions, activeAudio]);

  const activeSubtitleLabel = useMemo(() => {
    if (activeSubtitle === "off") return "Off";
    const found = subtitleOptions.find((s) => s.key === activeSubtitle);
    return found ? found.label : "Off";
  }, [subtitleOptions, activeSubtitle]);

  const selectAudioOption = useCallback(
    (option) => {
      const video = videoRef.current;
      const altAudio = altAudioRef.current;
      if (!option) return;

      if (option.type === "hls" && hlsRef.current) {
        hlsRef.current.audioTrack = option.index;
        activeAudioRef.current = option.key;
        setActiveAudio(option.key);
        showToast(`Audio: ${option.label}`);
        resetHideTimer();
        return;
      }

      if (option.type === "native" && video?.audioTracks) {
        for (let i = 0; i < video.audioTracks.length; i++) {
          video.audioTracks[i].enabled = i === option.index;
        }
        activeAudioRef.current = option.key;
        setActiveAudio(option.key);
        showToast(`Audio: ${option.label}`);
        resetHideTimer();
        return;
      }

      if (option.type === "cloud") {
        activeAudioRef.current = option.key;
        setActiveAudio(option.key);

        if ((activeHlsSessionRef.current.id || !option.url) && !option.isDefault && switchStreamRef.current) {
          showToast(`Switching audio: ${option.label}...`);
          switchStreamRef.current({
            targetTier: activeTierHeightRef.current,
            startTime: realCurrentTimeRef.current,
            audioStreamOverride: option.streamIndex,
            forceHls: !isCloudId(id),
            autoPlay: !video?.paused || buffering,
          });
          resetHideTimer();
          return;
        }

        if (activeHlsSessionRef.current.id && switchStreamRef.current) {
          showToast(`Switching audio: ${option.label}...`);
          switchStreamRef.current({
            targetTier: activeTierHeightRef.current,
            startTime: realCurrentTimeRef.current,
            audioStreamOverride: option.streamIndex,
            autoPlay: !video?.paused || buffering,
          });
          resetHideTimer();
          return;
        }

        if (option.isDefault) {
          usingAltAudioRef.current = false;
          setAltAudioSrc("");
          setAudioLoading(false);
          if (altAudio) {
            altAudio.pause();
            altAudio.removeAttribute("src");
            altAudio.load();
          }
          if (video) {
            video.muted = mutedRef.current;
            video.volume = volumeRef.current;
          }
          showToast(`Audio: ${option.label}`);
        } else {
          usingAltAudioRef.current = true;
          setAudioLoading(true);
          if (video) {
            video.muted = true;
          }
          setAltAudioSrc(resolveMediaUrl(option.url, id));
          showToast(`Loading audio: ${option.label}...`);
        }
        resetHideTimer();
      }
    },
    [buffering, resetHideTimer, showToast]
  );

  const selectSubtitleOption = useCallback(
    (key) => {
      setActiveSubtitle(key);
      if (key !== "off") {
        lastActiveSubtitleRef.current = key;
        const found = subtitleOptions.find((s) => s.key === key);
        showToast(`Subtitles: ${found?.label || "On"}`);
      } else {
        showToast("Subtitles off");
      }
      resetHideTimer();
    },
    [resetHideTimer, showToast, subtitleOptions]
  );

  const toggleSubtitlesShortcut = useCallback(() => {
    if (subtitleOptions.length === 0) {
      if (isOwner) {
        setSettingsOpen(true);
        setSettingsTab("subtitles");
        setShowControls(true);
        clearTimeout(hideTimerRef.current);
      } else {
        showToast("No subtitles available");
      }
      return;
    }
    if (activeSubtitle !== "off") {
      selectSubtitleOption("off");
      return;
    }
    const target =
      subtitleOptions.find((s) => s.key === lastActiveSubtitleRef.current)?.key ||
      subtitleOptions[0].key;
    selectSubtitleOption(target);
  }, [activeSubtitle, id, isOwner, selectSubtitleOption, showToast, subtitleOptions]);

  const handleUploadSubtitle = useCallback(
    async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      setSubUploading(true);
      try {
        const created = await uploadVideoSubtitle(id, file);
        const subData = await fetchVttSubData(created.url, hlsStartOffsetRef.current);
        if (!subData) {
          throw new Error("Could not load uploaded subtitle.");
        }
        setCloudSubtitles((prev) => [...prev, { ...created, ...subData }]);
        setActiveSubtitle(created.id);
        lastActiveSubtitleRef.current = created.id;
        showToast(`Added subtitle: ${created.label}`);
      } catch (err) {
        if (err.response?.status === 401) {
          showToast("Owner access required (401)");
        } else {
          showToast(err.response?.data?.message || err.message || "Subtitle upload failed");
        }
      } finally {
        setSubUploading(false);
      }
    },
    [fetchVttSubData, id, showToast]
  );

  const handleDeleteSubtitle = useCallback(
    async (subId) => {
      try {
        await deleteVideoSubtitle(id, subId);
        setCloudSubtitles((prev) => {
          const target = prev.find((s) => s.id === subId);
          if (target?.blobUrl) {
            URL.revokeObjectURL(target.blobUrl);
          }
          return prev.filter((s) => s.id !== subId);
        });
        setActiveSubtitle((prev) => (prev === subId ? "off" : prev));
        showToast("Subtitle removed");
      } catch (err) {
        if (err.response?.status === 401) {
          showToast("Owner access required (401)");
        } else {
          showToast("Could not delete subtitle");
        }
      }
    },
    [id, showToast]
  );

  // Sync alternate cloud audio track with <video>
  useEffect(() => {
    const video = videoRef.current;
    const altAudio = altAudioRef.current;
    if (!video || !altAudio || !altAudioSrc) return;

    const syncTime = () => {
      if (Math.abs(altAudio.currentTime - video.currentTime) > 0.25) {
        try {
          altAudio.currentTime = video.currentTime;
        } catch {
          // Ignore seek before metadata ready
        }
      }
    };

    const onAltCanPlay = () => {
      setAudioLoading(false);
      altAudio.playbackRate = video.playbackRate || 1;
      altAudio.volume = volumeRef.current;
      altAudio.muted = mutedRef.current;
      syncTime();
      if (!video.paused) {
        altAudio.play().catch(console.error);
      }
    };

    const onAltError = () => {
      setAudioLoading(false);
      showToast("Audio track unavailable");
    };

    const onVidPlay = () => {
      syncTime();
      altAudio.playbackRate = video.playbackRate || 1;
      altAudio.play().catch(console.error);
    };

    const onVidPause = () => {
      altAudio.pause();
    };

    const onVidSeeking = () => {
      syncTime();
    };

    const onVidRate = () => {
      altAudio.playbackRate = video.playbackRate || 1;
    };

    const onVidWaiting = () => {
      altAudio.pause();
    };

    const onVidPlaying = () => {
      if (altAudio.paused && altAudio.readyState >= 2) {
        syncTime();
        altAudio.play().catch(console.error);
      }
    };

    const onVidTimeUpdate = () => {
      if (!video.paused && altAudio.readyState >= 2 && Math.abs(altAudio.currentTime - video.currentTime) > 0.35) {
        try {
          altAudio.currentTime = video.currentTime;
        } catch {
          // Ignore drift sync errors during seek
        }
      }
    };

    altAudio.addEventListener("canplay", onAltCanPlay);
    altAudio.addEventListener("error", onAltError);
    video.addEventListener("play", onVidPlay);
    video.addEventListener("pause", onVidPause);
    video.addEventListener("seeking", onVidSeeking);
    video.addEventListener("seeked", onVidSeeking);
    video.addEventListener("ratechange", onVidRate);
    video.addEventListener("waiting", onVidWaiting);
    video.addEventListener("playing", onVidPlaying);
    video.addEventListener("timeupdate", onVidTimeUpdate);

    return () => {
      altAudio.removeEventListener("canplay", onAltCanPlay);
      altAudio.removeEventListener("error", onAltError);
      video.removeEventListener("play", onVidPlay);
      video.removeEventListener("pause", onVidPause);
      video.removeEventListener("seeking", onVidSeeking);
      video.removeEventListener("seeked", onVidSeeking);
      video.removeEventListener("ratechange", onVidRate);
      video.removeEventListener("waiting", onVidWaiting);
      video.removeEventListener("playing", onVidPlaying);
      video.removeEventListener("timeupdate", onVidTimeUpdate);
    };
  }, [altAudioSrc, showToast]);

  // Sleep countdown effect
  useEffect(() => {
    if (sleepRemainingSec <= 0) return;
    const interval = setInterval(() => {
      setSleepRemainingSec((prev) => {
        if (prev <= 1) {
          if (videoRef.current && !videoRef.current.paused) {
            videoRef.current.pause();
          }
          setSleepOption("off");
          showToast("Sleep timer paused video");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [sleepRemainingSec, showToast]);

  // Rebuild shifted VTT blob URLs whenever cloud HLS offset changes
  useEffect(() => {
    setCloudSubtitles((prev) => {
      if (prev.length === 0) return prev;
      return prev.map((sub) => {
        if (!sub.rawText) return sub;
        const shifted = shiftVttText(sub.rawText, hlsStartOffset);
        const blob = new Blob([shifted], { type: "text/vtt" });
        const blobUrl = URL.createObjectURL(blob);
        subtitleBlobUrlsRef.current.push(blobUrl);
        return { ...sub, blobUrl };
      });
    });
  }, [hlsStartOffset]);

  // Video DOM event bindings + auto-resume save/restore + Auto ABR stall/recovery monitor
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    resumeAppliedRef.current = false;
    lastCloudSyncAtRef.current = 0;
    const progressKey = `mediavault_progress_${id}`;

    const pushProgressSync = (seconds, totalDur, force = false) => {
      const cleanSec = Math.max(0, Math.floor(Number(seconds) || 0));
      const cleanDur = Math.max(0, Math.floor(Number(totalDur) || 0));
      const now = Date.now();
      if (!force && now - lastCloudSyncAtRef.current < 15000) return;
      lastCloudSyncAtRef.current = now;
      onProgressSyncRef.current?.(id, cleanSec, cleanDur);
      if (isOwnerRef.current) {
        saveCloudWatchProgress(id, cleanSec, cleanDur).catch(() => {});
      }
    };

    const attemptAutoDowngrade = () => {
      if (qualitySelectionRef.current !== "auto") return;
      if (switchingQualityRef.current) return;
      if (!isCloudId(id) && !activeHlsSessionRef.current.id) return;
      const now = Date.now();
      if (now - lastQualitySwitchAtRef.current < 8000) return;

      const srcTier = getTierHeight(sourceSizeRef.current.width, sourceSizeRef.current.height);
      const ladder = buildTierLadder(srcTier);
      const curIdx = ladder.indexOf(activeTierHeightRef.current);
      if (curIdx < 0 || curIdx >= ladder.length - 1) return;

      const nextLower = ladder[curIdx + 1];
      lastQualitySwitchAtRef.current = now;
      stallTimestampsRef.current = [];
      smoothSinceRef.current = 0;
      if (switchStreamRef.current) {
        showToast(`Auto adjusted to ${formatTierLabel(nextLower)}`);
        switchStreamRef.current({
          targetTier: nextLower,
          startTime: realCurrentTimeRef.current,
          autoPlay: true,
        });
      }
    };

    const updateTime = () => {
      const realTime = hlsStartOffsetRef.current + video.currentTime;
      realCurrentTimeRef.current = realTime;
      setCurrentTime(realTime);

      const totalDur = fullDurationRef.current || video.duration || 0;
      if (totalDur > 15 && realTime > 3) {
        if (totalDur - realTime < 8) {
          localStorage.removeItem(progressKey);
          pushProgressSync(0, totalDur, false);
        } else {
          localStorage.setItem(progressKey, String(Math.floor(realTime)));
          pushProgressSync(realTime, totalDur, false);
        }
      }
    };

    const updateMetadata = () => {
      const rawDur = video.duration || 0;
      const inHlsOffset = Boolean(activeHlsSessionRef.current.id);
      if (!inHlsOffset) {
        if (rawDur > 0 && Number.isFinite(rawDur)) {
          fullDurationRef.current = rawDur;
          setFullDuration(rawDur);
          setDuration(rawDur);
        }
        if (video.videoWidth > 0 && video.videoHeight > 0 && sourceSizeRef.current.width === 0) {
          const detected = { width: video.videoWidth, height: video.videoHeight };
          sourceSizeRef.current = detected;
          setSourceSize(detected);
          if (activeTierHeightRef.current === 0) {
            const tier = getTierHeight(detected.width, detected.height);
            activeTierHeightRef.current = tier;
            setActiveTierHeight(tier);
          }
        }
      } else if (fullDurationRef.current > 0) {
        setDuration(fullDurationRef.current);
      } else if (rawDur > 0 && Number.isFinite(rawDur)) {
        setDuration(hlsStartOffsetRef.current + rawDur);
      }

      setNativeSize({
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
      });

      if (video.audioTracks && video.audioTracks.length > 1) {
        const list = [];
        let enabledIdx = 0;
        for (let i = 0; i < video.audioTracks.length; i++) {
          const at = video.audioTracks[i];
          if (at.enabled) enabledIdx = i;
          list.push({
            index: i,
            label: at.label || formatLanguageName(at.language) || `Track ${i + 1}`,
            language: at.language || "und",
          });
        }
        setNativeAudioTracks(list);
        setActiveAudio(`native:${enabledIdx}`);
      }

      syncTextTracks();

      const totalDur = fullDurationRef.current || rawDur || 0;
      if (!resumeAppliedRef.current && totalDur > 20) {
        resumeAppliedRef.current = true;
        const localSaved = Number(localStorage.getItem(progressKey) || 0);
        const serverSaved = Number(videoMetaRef.current?.watchProgressSeconds || 0);
        const saved = Math.max(localSaved, serverSaved);
        if (saved > 5 && saved < totalDur - 8 && !inHlsOffset) {
          video.currentTime = saved;
          realCurrentTimeRef.current = saved;
          setCurrentTime(saved);
          setResumedFrom(saved);
        }
      }
    };

    const updateBuffered = () => {
      if (video.buffered && video.buffered.length > 0) {
        const rawEnd = video.buffered.end(video.buffered.length - 1);
        rawBufferedEndRef.current = rawEnd;
        setBufferedEnd(hlsStartOffsetRef.current + rawEnd);
      }
    };

    const onPlay = () => {
      setPlaying(true);
      setBuffering(false);
      smoothSinceRef.current = Date.now();
      scheduleHide(true);
    };

    const onPlaying = () => {
      setBuffering(false);
      clearTimeout(stallTimerRef.current);
      if (recoveringStreamRef.current) {
        recoveringStreamRef.current = false;
      }
      if (!smoothSinceRef.current) {
        smoothSinceRef.current = Date.now();
      }
    };

    const onPause = () => {
      setPlaying(false);
      smoothSinceRef.current = 0;
      clearTimeout(stallTimerRef.current);
      setShowControls(true);
      clearTimeout(hideTimerRef.current);
      const totalDur = fullDurationRef.current || video.duration || 0;
      if (realCurrentTimeRef.current > 5 && (totalDur <= 0 || totalDur - realCurrentTimeRef.current >= 8)) {
        pushProgressSync(realCurrentTimeRef.current, totalDur, true);
      }
    };

    const onEnded = () => {
      clearTimeout(stallTimerRef.current);
      smoothSinceRef.current = 0;
      if (sleepOption === "end") {
        setSleepOption("off");
      }
      localStorage.removeItem(progressKey);
      pushProgressSync(0, fullDurationRef.current || video.duration || 0, true);
    };

    const onWaiting = () => {
      setBuffering(true);
      smoothSinceRef.current = 0;
      if (
        qualitySelectionRef.current !== "auto" ||
        (!isCloudId(id) && !activeHlsSessionRef.current.id) ||
        video.paused ||
        video.seeking ||
        switchingQualityRef.current
      ) {
        return;
      }

      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = setTimeout(() => {
        if (
          video.paused ||
          video.readyState >= 3 ||
          qualitySelectionRef.current !== "auto" ||
          switchingQualityRef.current
        ) {
          return;
        }
        const now = Date.now();
        const recent = stallTimestampsRef.current.filter((t) => now - t < 25000);
        recent.push(now);
        stallTimestampsRef.current = recent;

        if (recent.length >= 2) {
          attemptAutoDowngrade();
          return;
        }

        // Single prolonged stall (> 4.5s total) also triggers step-down in Auto mode
        stallTimerRef.current = setTimeout(() => {
          if (
            !video.paused &&
            video.readyState < 3 &&
            qualitySelectionRef.current === "auto" &&
            !switchingQualityRef.current
          ) {
            attemptAutoDowngrade();
          }
        }, 2700);
      }, 1800);
    };

    const onCanPlay = () => {
      setBuffering(false);
      clearTimeout(stallTimerRef.current);
    };

    const diagnoseCloudStreamError = async (url) => {
      if (!url) return "";
      try {
        const res = await fetch(url, {
          headers: { Range: "bytes=0-1" },
          cache: "no-store",
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          if (/cap exceeded|bandwidth|class b/i.test(text)) {
            return "Backblaze B2 daily free download limit (1 GB/day) reached. Playback will work again after B2's daily reset (00:00 UTC) or after raising Caps & Alerts in Backblaze.";
          }
        }
      } catch {
        // Ignore diagnostic fetch failure
      }
      return "";
    };

    const onVideoError = () => {
      if (!video.getAttribute("src")) return;
      const code = video.error?.code;
      const resumePos = realCurrentTimeRef.current;
      const wasPlayingOrLoaded =
        resumePos > 2 ||
        video.videoWidth > 0 ||
        sourceSizeRef.current.width > 0;
      const currentStreamUrl = playbackInfoRef.current?.streamUrl || video.currentSrc || video.src;

      const showFallbackError = (customMsg = "") => {
        recoveringStreamRef.current = false;
        const msg = customMsg || (wasPlayingOrLoaded
          ? `Stream connection interrupted at ${formatTime(resumePos)}. Reload the page to resume.`
          : code === 4
            ? "This video format or codec is not supported by your browser. Cloud playback requires browser-compatible formats such as MP4 (H.264/AAC) or WebM."
            : "Unable to play this video stream. Try reloading the page.");
        setError(msg);
        setStatus(wasPlayingOrLoaded ? "Playback paused" : "Playback failed");
        setBuffering(false);
      };

      if (!isCloudId(id)) {
        showFallbackError();
        return;
      }

      if (recoveringStreamRef.current) return;
      recoveringStreamRef.current = true;
      setBuffering(true);

      diagnoseCloudStreamError(currentStreamUrl).then((b2CapMsg) => {
        if (b2CapMsg) {
          showFallbackError(b2CapMsg);
          return;
        }

        if (
          wasPlayingOrLoaded &&
          !activeHlsSessionRef.current.id &&
          streamRecoveryAttemptsRef.current < 2 &&
          switchStreamRef.current
        ) {
          streamRecoveryAttemptsRef.current += 1;
          setError("");
          setStatus("Refreshing stream link...");
          showToast("Refreshing stream connection...");
          getPlaybackInfo(id)
            .then((fresh) => {
              if (!fresh?.streamUrl) throw new Error("Empty stream URL");
              if (playbackInfoRef.current) {
                playbackInfoRef.current.streamUrl = fresh.streamUrl;
              }
              const targetTier =
                activeTierHeightRef.current ||
                playbackInfoRef.current?.sourceTierHeight ||
                0;
              return switchStreamRef.current({
                targetTier,
                startTime: resumePos,
                autoPlay: true,
              });
            })
            .catch(() => {
              showFallbackError();
            });
          return;
        }

        showFallbackError();
      });
    };

    const onWebkitBeginFs = () => {
      nativeVideoFullscreenRef.current = true;
      setFullscreen(true);
      syncTextTracks();
    };
    const onWebkitEndFs = () => {
      nativeVideoFullscreenRef.current = false;
      setFullscreen(false);
      syncTextTracks();
    };

    // Smooth playback auto-upgrade check (Auto mode only)
    const upgradeCheckInterval = setInterval(() => {
      if (
        qualitySelectionRef.current !== "auto" ||
        (!isCloudId(id) && !activeHlsSessionRef.current.id) ||
        video.paused ||
        switchingQualityRef.current ||
        !smoothSinceRef.current
      ) {
        return;
      }
      const srcTier = getTierHeight(sourceSizeRef.current.width, sourceSizeRef.current.height);
      if (!srcTier || activeTierHeightRef.current >= srcTier) return;

      const now = Date.now();
      if (now - smoothSinceRef.current < 45000) return;
      if (now - lastQualitySwitchAtRef.current < 60000) return;

      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn?.downlink > 0 && conn.downlink < 2.2) return;

      const ladder = buildTierLadder(srcTier);
      const curIdx = ladder.indexOf(activeTierHeightRef.current);
      if (curIdx > 0) {
        const nextHigher = ladder[curIdx - 1];
        lastQualitySwitchAtRef.current = now;
        smoothSinceRef.current = now;
        if (switchStreamRef.current) {
          showToast(`Auto upgraded to ${formatTierLabel(nextHigher)}`);
          switchStreamRef.current({
            targetTier: nextHigher,
            startTime: realCurrentTimeRef.current,
            autoPlay: true,
          });
        }
      }
    }, 10000);

    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("durationchange", updateMetadata);
    video.addEventListener("loadedmetadata", updateMetadata);
    video.addEventListener("progress", updateBuffered);
    video.addEventListener("play", onPlay);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onEnded);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("error", onVideoError);
    video.addEventListener("webkitbeginfullscreen", onWebkitBeginFs);
    video.addEventListener("webkitendfullscreen", onWebkitEndFs);

    const onFullscreenChange = () => {
      const active = Boolean(
        document.fullscreenElement || document.webkitFullscreenElement
      );
      setFullscreen(active);
      if (!active) {
        try {
          window.screen?.orientation?.unlock?.();
        } catch {
          // Ignore unsupported orientation unlock
        }
      }
    };

    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);

    return () => {
      clearInterval(upgradeCheckInterval);
      clearTimeout(stallTimerRef.current);
      video.removeEventListener("timeupdate", updateTime);
      video.removeEventListener("durationchange", updateMetadata);
      video.removeEventListener("loadedmetadata", updateMetadata);
      video.removeEventListener("progress", updateBuffered);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("error", onVideoError);
      video.removeEventListener("webkitbeginfullscreen", onWebkitBeginFs);
      video.removeEventListener("webkitendfullscreen", onWebkitEndFs);

      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
    };
  }, [id, scheduleHide, showToast, sleepOption, syncTextTracks]);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const handleKeyboard = (event) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement ||
        event.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      const jumpDur = fullDurationRef.current || videoRef.current?.duration || 0;
      if (event.key >= "0" && event.key <= "9" && jumpDur > 0) {
        event.preventDefault();
        seekTo((Number(event.key) / 10) * jumpDur);
        return;
      }

      switch (event.key.toLowerCase()) {
        case " ":
        case "k":
          event.preventDefault();
          togglePlay();
          break;
        case "arrowleft":
        case "j":
          event.preventDefault();
          seek(-10);
          break;
        case "arrowright":
        case "l":
          event.preventDefault();
          seek(10);
          break;
        case "arrowup":
          event.preventDefault();
          changeVolume(volume + 0.05);
          break;
        case "arrowdown":
          event.preventDefault();
          changeVolume(volume - 0.05);
          break;
        case "m":
          toggleMute();
          break;
        case "f":
          toggleFullscreen();
          break;
        case "t":
          setTheaterMode((prev) => !prev);
          break;
        case "p":
          if (pipSupported) togglePiP();
          break;
        case "z":
          cycleFitMode();
          break;
        case "c":
          toggleSubtitlesShortcut();
          break;
        case ">": {
          const idx = SPEED_RATES.indexOf(speed);
          if (idx >= 0 && idx < SPEED_RATES.length - 1) {
            changeSpeed(SPEED_RATES[idx + 1]);
          }
          break;
        }
        case "<": {
          const idx = SPEED_RATES.indexOf(speed);
          if (idx > 0) {
            changeSpeed(SPEED_RATES[idx - 1]);
          }
          break;
        }
      }
    };

    window.addEventListener("keydown", handleKeyboard);
    return () => window.removeEventListener("keydown", handleKeyboard);
  }, [
    volume,
    speed,
    pipSupported,
    togglePlay,
    seek,
    seekTo,
    changeVolume,
    toggleMute,
    toggleFullscreen,
    togglePiP,
    cycleFitMode,
    toggleSubtitlesShortcut,
    changeSpeed,
  ]);

  // Load playback stream & dynamic cloud quality switcher
  useEffect(() => {
    let cancelled = false;

    const stopActiveHlsSession = async () => {
      const current = activeHlsSessionRef.current;
      if (!current?.id) return;
      activeHlsSessionRef.current = { id: null, isCloud: false };
      try {
        await deleteHlsSession(current.id, current.isCloud);
      } catch (err) {
        console.error("Could not stop HLS session:", err);
      }
    };

    const destroyMediaOnly = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (altAudioRef.current) {
        altAudioRef.current.pause();
        altAudioRef.current.removeAttribute("src");
        altAudioRef.current.load();
      }
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.removeAttribute("src");
        videoRef.current.load();
        videoRef.current.muted = mutedRef.current;
        videoRef.current.volume = volumeRef.current;
      }
      usingAltAudioRef.current = false;
    };

    const destroyAll = () => {
      destroyMediaOnly();
      subtitleBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      subtitleBlobUrlsRef.current = [];
    };

    const waitForPlaylist = async (url, token) => {
      for (let attempt = 1; attempt <= 60; attempt++) {
        if (cancelled || token !== switchTokenRef.current) return false;
        setStatus(`Preparing ${formatTierLabel(activeTierHeightRef.current)} stream... (${attempt * 2}s)`);
        try {
          const response = await fetch(url, { cache: "no-store" });
          if (response.ok) return true;
          if (response.status !== 503) throw new Error("Stream preparation failed.");
        } catch (err) {
          if (err.name !== "TypeError") throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      throw new Error("Stream preparation timed out after 120 seconds.");
    };

    const switchCloudStream = async ({
      targetTier,
      startTime = 0,
      audioStreamOverride = null,
      forceHls = false,
      autoPlay = true,
    }) => {
      const info = playbackInfoRef.current;
      if (!info) return;

      const token = ++switchTokenRef.current;
      switchingQualityRef.current = true;
      setBuffering(true);
      clearTimeout(stallTimerRef.current);

      await stopActiveHlsSession();
      destroyMediaOnly();
      if (cancelled || token !== switchTokenRef.current) {
        switchingQualityRef.current = false;
        return;
      }

      const safeStart = Math.max(0, Number(startTime) || 0);
      const srcTier = info.sourceTierHeight || getTierHeight(sourceSizeRef.current.width, sourceSizeRef.current.height);
      const canPlayDirect = info.action === "PLAY_ORIGINAL" && Boolean(info.streamUrl);
      const useDirect = canPlayDirect && !forceHls && (!srcTier || targetTier >= srcTier);
      const localApiBase = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, "");
      const streamBaseURL = isCloudId(id) ? window.location.origin : localApiBase;

      try {
        if (useDirect) {
          hlsStartOffsetRef.current = 0;
          setHlsStartOffset(0);
          rawBufferedEndRef.current = 0;
          setBufferedEnd(0);
          activeTierHeightRef.current = srcTier || 0;
          setActiveTierHeight(srcTier || 0);
          setPlaybackMode("Direct stream");
          setStatus("Ready to play");

          const video = videoRef.current;
          if (!video) return;

          const streamUrl = new URL(info.streamUrl, `${streamBaseURL}/`).href;

          const currentAudioKey = activeAudioRef.current;
          const tracks = cloudAudioTracksRef.current;
          if (tracks.length > 0 && String(currentAudioKey).startsWith("cloud:")) {
            const chosenIdx = Number(String(currentAudioKey).slice(6));
            const defaultTrack = tracks.find((t) => t.defaultTrack) || tracks[0];
            const chosenTrack = tracks.find((t) => t.streamIndex === chosenIdx);
            if (chosenTrack && chosenTrack.url && chosenTrack.streamIndex !== defaultTrack?.streamIndex) {
              usingAltAudioRef.current = true;
              video.muted = true;
              setAltAudioSrc(resolveMediaUrl(chosenTrack.url, id));
            } else {
              usingAltAudioRef.current = false;
              setAltAudioSrc("");
              video.muted = mutedRef.current;
              video.volume = volumeRef.current;
            }
          }

          const onLoaded = () => {
            video.removeEventListener("loadedmetadata", onLoaded);
            if (cancelled || token !== switchTokenRef.current) return;
            if (safeStart > 0.5 && (!video.duration || safeStart < video.duration - 2)) {
              video.currentTime = safeStart;
              realCurrentTimeRef.current = safeStart;
              setCurrentTime(safeStart);
            }
            video.playbackRate = speedRef.current;
            switchingQualityRef.current = false;
            if (autoPlay) video.play().catch(console.error);
          };
          video.addEventListener("loadedmetadata", onLoaded);
          video.src = streamUrl;
          video.load();
          return;
        }

        // Ephemeral HLS transcode (Cloud downgrade OR Local incompatible MKV/HEVC/DTS OR local downgrade)
        const resolvedTier = targetTier > 0 ? targetTier : srcTier;
        hlsStartOffsetRef.current = safeStart;
        setHlsStartOffset(safeStart);
        realCurrentTimeRef.current = safeStart;
        setCurrentTime(safeStart);
        rawBufferedEndRef.current = 0;
        setBufferedEnd(safeStart);
        activeTierHeightRef.current = resolvedTier;
        setActiveTierHeight(resolvedTier);
        setPlaybackMode(resolvedTier > 0 ? `${formatTierLabel(resolvedTier)} HLS` : "HLS adaptive");
        setStatus(
          resolvedTier > 0
            ? `Preparing ${formatTierLabel(resolvedTier)} stream...`
            : "Preparing compatible stream..."
        );

        usingAltAudioRef.current = false;
        setAltAudioSrc("");
        setAudioLoading(false);

        let audioIdx = -1;
        if (typeof audioStreamOverride === "number" && audioStreamOverride >= 0) {
          audioIdx = audioStreamOverride;
        } else if (String(activeAudioRef.current).startsWith("cloud:")) {
          audioIdx = Number(String(activeAudioRef.current).slice(6));
        }

        const session = await startHlsPlayback(id, {
          height: resolvedTier,
          start: safeStart,
          audioStream: audioIdx,
        });

        const sessionIsCloud = isCloudId(id);
        if (cancelled || token !== switchTokenRef.current) {
          await deleteHlsSession(session.sessionId, sessionIsCloud);
          return;
        }

        activeHlsSessionRef.current = { id: session.sessionId, isCloud: sessionIsCloud };
        const playlistUrl = sessionIsCloud
          ? resolveCloudUrl(session.playlistUrl)
          : new URL(session.playlistUrl, `${localApiBase}/`).href;

        const ready = await waitForPlaylist(playlistUrl, token);
        if (cancelled || token !== switchTokenRef.current || !ready) return;

        const video = videoRef.current;
        if (!video) return;

        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            maxBufferLength: 16,
            maxMaxBufferLength: 32,
          });
          hls.subtitleDisplay = false;
          hlsRef.current = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
            if (cancelled || token !== switchTokenRef.current) return;
            switchingQualityRef.current = false;
            if (Array.isArray(data?.subtitleTracks) && data.subtitleTracks.length > 0) {
              setHlsSubtitles(
                data.subtitleTracks.map((s, idx) => ({
                  index: idx,
                  name: s.name,
                  lang: s.lang,
                }))
              );
            }
            setStatus(resolvedTier > 0 ? `Playing ${formatTierLabel(resolvedTier)}` : "Playing HLS stream");
            video.muted = mutedRef.current;
            video.volume = volumeRef.current;
            video.playbackRate = speedRef.current;
            if (autoPlay) video.play().catch(console.error);
          });

          hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_, data) => {
            if (cancelled) return;
            const list = data?.subtitleTracks || [];
            setHlsSubtitles(
              list.map((s, idx) => ({
                index: idx,
                name: s.name,
                lang: s.lang,
              }))
            );
          });

          hls.on(Hls.Events.ERROR, (_, data) => {
            if (!data.fatal || cancelled || token !== switchTokenRef.current) return;
            switchingQualityRef.current = false;
            if (
              qualitySelectionRef.current === "auto" &&
              data.type === Hls.ErrorTypes.NETWORK_ERROR
            ) {
              const ladder = buildTierLadder(srcTier);
              const idx = ladder.indexOf(resolvedTier);
              if (idx >= 0 && idx < ladder.length - 1) {
                const lower = ladder[idx + 1];
                showToast(`Auto adjusted to ${formatTierLabel(lower)}`);
                switchCloudStream({ targetTier: lower, startTime: realCurrentTimeRef.current, autoPlay: true });
                return;
              }
            }
            setError(`Stream interrupted at ${formatTierLabel(resolvedTier)}. Try another resolution.`);
            setStatus("Playback failed");
            setBuffering(false);
            destroyMediaOnly();
            stopActiveHlsSession();
          });

          hls.loadSource(playlistUrl);
          hls.attachMedia(video);
          return;
        }

        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = playlistUrl;
          video.load();
          video.playbackRate = speedRef.current;
          switchingQualityRef.current = false;
          if (autoPlay) video.play().catch(console.error);
          setStatus(resolvedTier > 0 ? `Playing ${formatTierLabel(resolvedTier)}` : "Playing HLS stream");
          return;
        }

        throw new Error("Your browser does not support HLS playback.");
      } catch (err) {
        switchingQualityRef.current = false;
        setBuffering(false);
        if (!cancelled && token === switchTokenRef.current) {
          setError(err.message || "Could not switch video quality.");
          setStatus("Playback failed");
        }
        await stopActiveHlsSession();
      }
    };

    switchStreamRef.current = switchCloudStream;

    const handlePageUnload = () => {
      const active = activeHlsSessionRef.current;
      if (active?.id) {
        deleteHlsSession(active.id, active.isCloud, true);
      }
    };
    window.addEventListener("pagehide", handlePageUnload);

    const playVideo = async () => {
      try {
        switchTokenRef.current++;
        setStatus("Checking video compatibility...");
        setError("");
        setPlaybackMode("");
        setHlsLevels([]);
        setSelectedLevel(-1);
        setQualitySelection("auto");
        qualitySelectionRef.current = "auto";
        setActiveTierHeight(0);
        activeTierHeightRef.current = 0;
        setSourceSize({ width: 0, height: 0 });
        sourceSizeRef.current = { width: 0, height: 0 };
        setNativeSize({ width: 0, height: 0 });
        setFullDuration(0);
        fullDurationRef.current = 0;
        setHlsStartOffset(0);
        hlsStartOffsetRef.current = 0;
        realCurrentTimeRef.current = 0;
        rawBufferedEndRef.current = 0;
        setResumedFrom(0);
        setCloudSubtitles([]);
        setHlsSubtitles([]);
        setActiveSubtitle("off");
        setCloudAudioTracks([]);
        cloudAudioTracksRef.current = [];
        setHlsAudioTracks([]);
        setNativeAudioTracks([]);
        setActiveAudio("default");
        activeAudioRef.current = "default";
        setAltAudioSrc("");
        setAudioLoading(false);
        lastActiveSubtitleRef.current = "";
        stallTimestampsRef.current = [];
        smoothSinceRef.current = 0;
        streamRecoveryAttemptsRef.current = 0;
        recoveringStreamRef.current = false;

        const playback = await getPlaybackInfo(id);
        if (cancelled) return;

        if (Array.isArray(playback.audioTracks) && playback.audioTracks.length > 0) {
          setCloudAudioTracks(playback.audioTracks);
          cloudAudioTracksRef.current = playback.audioTracks;
          const def =
            playback.audioTracks.find((t) => t.defaultTrack) || playback.audioTracks[0];
          if (def) {
            const key = `cloud:${def.streamIndex}`;
            setActiveAudio(key);
            activeAudioRef.current = key;
          }
        }

        if (Array.isArray(playback.subtitles) && playback.subtitles.length > 0) {
          Promise.all(
            playback.subtitles.map(async (sub) => {
              const data = await fetchVttSubData(sub.url, hlsStartOffsetRef.current);
              return data ? { ...sub, ...data } : null;
            })
          ).then((loadedSubs) => {
            if (cancelled) return;
            setCloudSubtitles(loadedSubs.filter(Boolean));
          });
        }

        const localApiBase = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, "");
        const baseURL = isCloudId(id) ? window.location.origin : localApiBase;

        const probedWidth = Number(playback.videoWidth || 0);
        const probedHeight = Number(playback.videoHeight || 0);
        const probedDur = Number(playback.durationSeconds || 0);

        if (probedWidth > 0 && probedHeight > 0) {
          sourceSizeRef.current = { width: probedWidth, height: probedHeight };
          setSourceSize({ width: probedWidth, height: probedHeight });
        }
        if (probedDur > 0) {
          fullDurationRef.current = probedDur;
          setFullDuration(probedDur);
          setDuration(probedDur);
        }

        const srcTier = getTierHeight(probedWidth, probedHeight);
        playbackInfoRef.current = {
          action: playback.action,
          streamUrl: playback.streamUrl || "",
          sourceTierHeight: srcTier,
          fullDuration: probedDur,
        };

        let startAt = 0;
        const localSaved = Number(localStorage.getItem(`mediavault_progress_${id}`) || 0);
        const serverSaved = Number(videoMetaRef.current?.watchProgressSeconds || 0);
        const saved = Math.max(localSaved, serverSaved);
        if (saved > 5 && (!probedDur || saved < probedDur - 8)) {
          startAt = saved;
          setResumedFrom(saved);
        }

        const ladder = buildTierLadder(srcTier);

        if (playback.action === "PLAY_ORIGINAL") {
          const initialTier = isCloudId(id) && ladder.length > 0
            ? pickInitialAutoTier(ladder)
            : srcTier;

          if (isCloudId(id) && initialTier > 0 && initialTier < srcTier) {
            if (startAt > 0) resumeAppliedRef.current = true;
            await switchCloudStream({
              targetTier: initialTier,
              startTime: startAt,
              autoPlay: true,
            });
            return;
          }

          const streamUrl = new URL(playback.streamUrl, `${baseURL}/`).href;
          setPlaybackMode("Direct stream");
          setStatus("Ready to play");
          if (srcTier > 0) {
            activeTierHeightRef.current = srcTier;
            setActiveTierHeight(srcTier);
          }

          videoRef.current.src = streamUrl;
          videoRef.current.load();
          videoRef.current.play().catch(console.error);
          return;
        }

        // Local incompatible container / audio / HEVC -> unified seekable HLS transcode
        let initialLocalTier = ladder.length > 0 ? pickInitialAutoTier(ladder) : srcTier;
        if (!isCloudId(id) && initialLocalTier >= 2160 && ladder.includes(1080)) {
          initialLocalTier = 1080;
        }
        if (startAt > 0) resumeAppliedRef.current = true;
        await switchCloudStream({
          targetTier: initialLocalTier,
          startTime: startAt,
          autoPlay: true,
        });
        return;
      } catch (err) {
        console.error("Playback error:", err);
        if (!cancelled) {
          setError(err.message);
          setStatus("Playback failed");
        }
        await stopActiveHlsSession();
      }
    };

    destroyAll();
    playVideo();

    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", handlePageUnload);
      clearTimeout(hideTimerRef.current);
      clearTimeout(tapTimerRef.current);
      clearTimeout(feedbackTimerRef.current);
      clearTimeout(stallTimerRef.current);
      destroyAll();
      stopActiveHlsSession();
    };
  }, [id, fetchVttSubData, showToast]);

  useEffect(() => {
    if (resumedFrom <= 0 || !playing || buffering) return;
    const timer = setTimeout(() => {
      setResumedFrom(0);
    }, 6000);
    return () => clearTimeout(timer);
  }, [resumedFrom, playing, buffering]);

  const effectiveDuration = fullDuration > 0 ? fullDuration : duration;
  const progress = effectiveDuration ? (currentTime / effectiveDuration) * 100 : 0;
  const bufferedProgress = effectiveDuration
    ? Math.min(100, (bufferedEnd / effectiveDuration) * 100)
    : 0;

  const sourceTierHeight =
    getTierHeight(sourceSize.width, sourceSize.height) ||
    getTierHeight(nativeSize.width, nativeSize.height);

  const tierLadder = useMemo(
    () => buildTierLadder(sourceTierHeight),
    [sourceTierHeight]
  );

  const resolutionLabel =
    activeTierHeight > 0
      ? formatTierLabel(activeTierHeight)
      : selectedLevel >= 0 && hlsLevels[selectedLevel]
        ? `${hlsLevels[selectedLevel].height}p`
        : sourceTierHeight > 0
          ? formatTierLabel(sourceTierHeight)
          : getResolutionLabel(nativeSize.width, nativeSize.height);

  const activeQualityText =
    tierLadder.length > 0
      ? qualitySelection === "auto"
        ? `Auto (${resolutionLabel})`
        : formatTierLabel(Number(qualitySelection))
      : hlsLevels.length > 1
        ? selectedLevel === -1
          ? `Auto (${resolutionLabel})`
          : resolutionLabel
        : resolutionLabel;

  return (
    <div className={`cinema-page ${theaterMode ? "theater-active" : ""}`}>
      <div className="cinema-heading">
        <div>
          <Link to="/" className="cinema-back-link">
            ← Back to Library
          </Link>
          <span className="cinema-eyebrow">MEDIAVAULT CINEMA</span>
          <h1>{videoMeta?.title || "Now Playing"}</h1>
          <p>{status}</p>
        </div>

        <div className="cinema-badges">
          {videoMeta?.releaseYear && (
            <span className="playback-badge">{videoMeta.releaseYear}</span>
          )}
          {videoMeta?.category === "Series" && (videoMeta?.seasonNumber || videoMeta?.episodeNumber) && (
            <span className="playback-badge">
              {videoMeta.seasonNumber ? `S${videoMeta.seasonNumber}` : ""}
              {videoMeta.episodeNumber ? `E${videoMeta.episodeNumber}` : ""}
            </span>
          )}
          {videoMeta?.category && (
            <span className="playback-badge">{videoMeta.category}</span>
          )}
          {(activeTierHeight > 0 || nativeSize.height > 0) && (
            <span className="playback-badge badge-quality">{activeQualityText}</span>
          )}
          {playbackMode && (
            <span className="playback-badge">{playbackMode}</span>
          )}
        </div>
      </div>

      {error && <div className="cinema-error">{error}</div>}

      <div
        ref={containerRef}
        className={`cinema-player ${
          showControls ? "controls-visible" : "controls-hidden"
        } ${controlsLocked ? "controls-locked" : ""} ${fullscreen ? "cinema-fullscreen" : ""} ${
          pseudoFullscreen ? "cinema-pseudo-fullscreen" : ""
        } preset-${picturePreset} sub-size-${subtitleSize}`}
        onMouseMove={resetHideTimer}
        onMouseLeave={() => {
          if (playing && !settingsOpen) {
            setShowControls(false);
          }
        }}
        onTouchEnd={handleTouchSurface}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          loop={loop}
          className={`video-fit-${fitMode}`}
          onClick={() => {
            if (Date.now() - lastTouchEndAtRef.current < 550) return;
            togglePlay();
          }}
          onDoubleClick={() => {
            if (Date.now() - lastTouchEndAtRef.current < 550) return;
            toggleFullscreen();
          }}
        >
          {cloudSubtitles.map((sub) => (
            <track
              key={sub.id}
              kind="subtitles"
              label={sub.label || "Subtitles"}
              srcLang={sub.language || "und"}
              src={sub.blobUrl}
              onLoad={syncTextTracks}
            />
          ))}
        </video>

        <audio
          ref={altAudioRef}
          src={altAudioSrc || undefined}
          preload="auto"
          style={{ display: "none" }}
        />

        {activeSubtitle !== "off" && activeCues.length > 0 && (
          <div className="cinema-subtitles-layer" aria-live="off">
            {activeCues.map((cueText, idx) => {
              const content = renderCueLines(cueText);
              if (!content) return null;
              return (
                <div key={`${idx}-${cueText}`} className="cinema-subtitle-cue-wrap">
                  <span className="cinema-subtitle-cue">{content}</span>
                </div>
              );
            })}
          </div>
        )}

        {feedbackToast && (
          <div className="seek-feedback" aria-live="polite">
            {feedbackToast}
          </div>
        )}

        {(audioLoading || (buffering && playing)) && (
          <div className="player-buffering-center" role="status" aria-label="Buffering">
            <div className="player-buffering-spinner" />
          </div>
        )}

        {resumedFrom > 0 && showControls && !controlsLocked && (
          <div className="resume-pill">
            <button
              type="button"
              className="resume-pill-action"
              onClick={() => {
                seekTo(0);
                setResumedFrom(0);
                localStorage.removeItem(`mediavault_progress_${id}`);
                showToast("Restarted from beginning");
              }}
            >
              <span>Resumed at {formatTime(resumedFrom)}</span>
              <span className="resume-pill-sep">·</span>
              <strong>Start over</strong>
            </button>
            <button
              type="button"
              className="resume-pill-close"
              onClick={() => setResumedFrom(0)}
              aria-label="Dismiss resume notice"
              title="Dismiss"
            >
              ×
            </button>
          </div>
        )}

        {controlsLocked && showControls && (
          <button
            type="button"
            className="lock-pill"
            onClick={() => {
              setControlsLocked(false);
              resetHideTimer();
              showToast("Controls unlocked");
            }}
          >
            <Icon name="lock" /> Screen Locked · Tap to unlock
          </button>
        )}

        {showStats && (
          <div className="stats-hud">
            <div><strong>Resolution:</strong> {nativeSize.width ? `${nativeSize.width}×${nativeSize.height} (${activeQualityText})` : activeQualityText}</div>
            <div><strong>Stream:</strong> {playbackMode || "Standard"}</div>
            <div><strong>Audio / Sub:</strong> {activeAudioLabel} · {activeSubtitleLabel}</div>
            <div><strong>Speed / Fit:</strong> {speed}x · {fitMode}</div>
            {videoMeta?.size > 0 && <div><strong>File Size:</strong> {formatBytes(videoMeta.size)}</div>}
            <div><strong>Buffer:</strong> {Math.round(bufferedProgress)}%</div>
          </div>
        )}

        {!controlsLocked && !(audioLoading || (buffering && playing)) && (
          <div className={`center-controls ${!playing || showControls ? "visible" : ""}`}>
            <button
              type="button"
              className="center-skip mobile-only"
              onClick={() => seek(-10)}
              aria-label="Back 10 seconds"
            >
              <svg viewBox="0 0 36 36" aria-hidden="true">
                <path d="M9 9H3V3" />
                <path d="M4 9a14 14 0 1 1-1 12" />
                <text x="18" y="21">10</text>
              </svg>
            </button>

            <button
              type="button"
              className={`center-play ${playing ? "mobile-only-play" : ""}`}
              onClick={togglePlay}
              aria-label={playing ? "Pause video" : "Play video"}
            >
              <Icon name={playing ? "pause" : "play"} />
            </button>

            <button
              type="button"
              className="center-skip mobile-only"
              onClick={() => seek(10)}
              aria-label="Forward 10 seconds"
            >
              <svg viewBox="0 0 36 36" aria-hidden="true">
                <path d="M27 9h6V3" />
                <path d="M32 9a14 14 0 1 0 1 12" />
                <text x="18" y="21">10</text>
              </svg>
            </button>
          </div>
        )}

        {!controlsLocked && (
          <div className="cinema-overlay">
            <div className="cinema-top">
              <span className="cinema-top-title">{videoMeta?.title || "MEDIAVAULT"}</span>
              <div className="cinema-top-actions">
                {sleepRemainingSec > 0 && (
                  <span className="top-chip">Sleep {formatTime(sleepRemainingSec)}</span>
                )}
                {(activeTierHeight > 0 || nativeSize.height > 0) && (
                  <span className="top-chip">{activeQualityText}</span>
                )}
                <button
                  type="button"
                  className="top-icon-btn"
                  onClick={handleDownload}
                  title="Download video"
                  aria-label="Download video"
                >
                  <Icon name="download" />
                </button>
                <button
                  type="button"
                  className="top-icon-btn"
                  onClick={handleShare}
                  title="Share or copy link"
                  aria-label="Share video link"
                >
                  <Icon name="share" />
                </button>
                <button
                  type="button"
                  className="top-icon-btn"
                  onClick={() => {
                    setControlsLocked(true);
                    setSettingsOpen(false);
                  }}
                  title="Lock screen controls"
                  aria-label="Lock screen controls"
                >
                  <Icon name="lock" />
                </button>
              </div>
            </div>

            <div className="cinema-controls">
              <div className="seek-wrapper">
                {hoverSeek && (
                  <div
                    className="seek-tooltip"
                    style={{ left: `${hoverSeek.percent}%` }}
                  >
                    {formatTime(hoverSeek.time)}
                  </div>
                )}
                <input
                  className="seek-bar"
                  type="range"
                  min="0"
                  max={effectiveDuration || 0}
                  step="0.1"
                  value={Math.min(currentTime, effectiveDuration || 0)}
                  style={{
                    "--progress": `${progress}%`,
                    "--buffered": `${bufferedProgress}%`,
                  }}
                  onMouseMove={(e) => {
                    if (!effectiveDuration) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(
                      0,
                      Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)
                    );
                    setHoverSeek({ percent: pct, time: (pct / 100) * effectiveDuration });
                  }}
                  onMouseLeave={() => setHoverSeek(null)}
                  onTouchStart={(e) => {
                    if (!effectiveDuration || !e.touches?.[0]) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(
                      0,
                      Math.min(100, ((e.touches[0].clientX - rect.left) / rect.width) * 100)
                    );
                    setHoverSeek({ percent: pct, time: (pct / 100) * effectiveDuration });
                  }}
                  onTouchMove={(e) => {
                    if (!effectiveDuration || !e.touches?.[0]) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(
                      0,
                      Math.min(100, ((e.touches[0].clientX - rect.left) / rect.width) * 100)
                    );
                    setHoverSeek({ percent: pct, time: (pct / 100) * effectiveDuration });
                  }}
                  onTouchEnd={() => setHoverSeek(null)}
                  onChange={(e) => {
                    seekTo(Number(e.target.value));
                  }}
                  aria-label="Seek"
                />
              </div>

              <div className="control-row">
                <div className="control-group control-left">
                  <button
                    type="button"
                    onClick={togglePlay}
                    title="Play/Pause (Space)"
                    aria-label="Play or pause"
                  >
                    <Icon name={playing ? "pause" : "play"} />
                  </button>

                  {prevVideo && (
                    <button
                      type="button"
                      className="desktop-only"
                      onClick={() => navigate(`/watch/${prevVideo.id}`)}
                      title={`Previous: ${prevVideo.title}`}
                      aria-label="Previous video"
                    >
                      <Icon name="prev" />
                    </button>
                  )}

                  {nextVideo && (
                    <button
                      type="button"
                      className="desktop-only"
                      onClick={() => navigate(`/watch/${nextVideo.id}`)}
                      title={`Next: ${nextVideo.title}`}
                      aria-label="Next video"
                    >
                      <Icon name="next" />
                    </button>
                  )}

                  <button
                    type="button"
                    className="skip-button desktop-only"
                    onClick={() => seek(-10)}
                    title="Back 10 seconds (J / ←)"
                    aria-label="Back 10 seconds"
                  >
                    <svg viewBox="0 0 36 36" aria-hidden="true">
                      <path d="M9 9H3V3" />
                      <path d="M4 9a14 14 0 1 1-1 12" />
                      <text x="18" y="21">10</text>
                    </svg>
                  </button>

                  <button
                    type="button"
                    className="skip-button desktop-only"
                    onClick={() => seek(10)}
                    title="Forward 10 seconds (L / →)"
                    aria-label="Forward 10 seconds"
                  >
                    <svg viewBox="0 0 36 36" aria-hidden="true">
                      <path d="M27 9h6V3" />
                      <path d="M32 9a14 14 0 1 0 1 12" />
                      <text x="18" y="21">10</text>
                    </svg>
                  </button>

                  <button
                    type="button"
                    onClick={toggleMute}
                    title="Mute (M)"
                    aria-label="Toggle mute"
                  >
                    <Icon name={muted || volume === 0 ? "mute" : "volume"} />
                  </button>

                  <div className="volume-control-wrap desktop-only">
                    <input
                      className="volume-slider"
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={muted ? 0 : volume}
                      style={{ "--vol": `${muted ? 0 : Math.round(volume * 100)}%` }}
                      onChange={(e) => changeVolume(e.target.value)}
                      aria-label="Volume"
                    />
                  </div>

                  <span className="time-display">
                    <span>{formatTime(currentTime)}</span>
                    <span className="time-sep">/</span>
                    <span className="time-total">{formatTime(effectiveDuration)}</span>
                  </span>
                </div>

                <div className="control-group control-right">
                  {(subtitleOptions.length > 0 || isOwner) && (
                    <button
                      type="button"
                      className={`pill-control cc-control ${activeSubtitle !== "off" ? "active" : ""}`}
                      onClick={toggleSubtitlesShortcut}
                      title="Subtitles / Captions (C)"
                      aria-label="Toggle subtitles"
                    >
                      <Icon name="cc" />
                      <span>CC</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className={`pill-control ${fitMode !== "contain" ? "active" : ""}`}
                    onClick={cycleFitMode}
                    title="Video Fit / Zoom (Z)"
                    aria-label="Cycle video fit mode"
                  >
                    {fitMode === "contain" ? "Fit" : fitMode === "cover" ? "Zoom" : "Fill"}
                  </button>

                  <div className="settings-anchor">
                    <button
                      type="button"
                      className={`pill-control settings-trigger ${settingsOpen ? "active" : ""}`}
                      onClick={() => {
                        setSettingsOpen((prev) => !prev);
                        setSettingsTab("main");
                        setShowControls(true);
                        clearTimeout(hideTimerRef.current);
                      }}
                      title="Quality, Audio, Subtitles & Player Options"
                      aria-label="Player settings"
                      aria-expanded={settingsOpen}
                    >
                      <Icon name="settings" />
                      <span className="settings-badge-text">
                        {(activeTierHeight > 0 || nativeSize.height > 0) ? resolutionLabel : `${speed}x`}
                      </span>
                    </button>

                    {settingsOpen && (
                      <div className="settings-popover" role="menu">
                        {settingsTab === "main" && (
                          <>
                            <span className="speed-heading">PLAYER OPTIONS</span>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setSettingsTab("audio")}
                            >
                              <span>Audio Track</span>
                              <span className="settings-val">{activeAudioLabel} ›</span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setSettingsTab("subtitles")}
                            >
                              <span>Subtitles</span>
                              <span className="settings-val">{activeSubtitleLabel} ›</span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setSettingsTab("quality")}
                            >
                              <span>Resolution</span>
                              <span className="settings-val">{activeQualityText} ›</span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setSettingsTab("speed")}
                            >
                              <span>Playback Speed</span>
                              <span className="settings-val">{speed === 1 ? "Normal" : `${speed}x`} ›</span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setSettingsTab("picture")}
                            >
                              <span>Picture Mode</span>
                              <span className="settings-val">
                                {PICTURE_PRESETS.find((p) => p.id === picturePreset)?.label} ›
                              </span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setSettingsTab("sleep")}
                            >
                              <span>Sleep Timer</span>
                              <span className="settings-val">
                                {sleepRemainingSec > 0
                                  ? formatTime(sleepRemainingSec)
                                  : SLEEP_OPTIONS.find((s) => s.id === sleepOption)?.label}{" "}
                                ›
                              </span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={toggleLoop}
                            >
                              <span>Loop Video</span>
                              <span className="settings-val">{loop ? "On" : "Off"}</span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => setShowStats((prev) => !prev)}
                            >
                              <span>Stream Stats</span>
                              <span className="settings-val">{showStats ? "On" : "Off"}</span>
                            </button>

                            <button
                              type="button"
                              className="settings-row"
                              onClick={() => {
                                handleDownload();
                                setSettingsOpen(false);
                              }}
                            >
                              <span>Download Video</span>
                              <span className="settings-val">
                                {videoMeta?.size > 0 ? formatBytes(videoMeta.size) : "Save"} ↓
                              </span>
                            </button>
                          </>
                        )}

                        {settingsTab === "audio" && (
                          <>
                            <button
                              type="button"
                              className="settings-back"
                              onClick={() => setSettingsTab("main")}
                            >
                              ‹ Audio Track
                            </button>
                            {audioOptions.length > 0 ? (
                              <>
                                {audioOptions.map((opt) => (
                                  <button
                                    type="button"
                                    key={opt.key}
                                    className={`speed-option ${activeAudio === opt.key ? "selected" : ""}`}
                                    onClick={() => {
                                      selectAudioOption(opt);
                                      setSettingsOpen(false);
                                    }}
                                  >
                                    <span className="track-option-label">{opt.label}</span>
                                    {activeAudio === opt.key && <span className="speed-check">✓</span>}
                                  </button>
                                ))}
                                {audioLoading && (
                                  <div className="settings-info-block">
                                    <p>Extracting &amp; syncing audio track...</p>
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="settings-info-block">
                                <div className="speed-option selected">
                                  <span>Default Audio</span>
                                  <span className="speed-check">✓</span>
                                </div>
                                <p>No alternate audio tracks detected in this file.</p>
                              </div>
                            )}
                          </>
                        )}

                        {settingsTab === "subtitles" && (
                          <>
                            <button
                              type="button"
                              className="settings-back"
                              onClick={() => setSettingsTab("main")}
                            >
                              ‹ Subtitles
                            </button>

                            <button
                              type="button"
                              className={`speed-option ${activeSubtitle === "off" ? "selected" : ""}`}
                              onClick={() => {
                                selectSubtitleOption("off");
                                setSettingsOpen(false);
                              }}
                            >
                              <span>Off</span>
                              {activeSubtitle === "off" && <span className="speed-check">✓</span>}
                            </button>

                            {subtitleOptions.map((sub) => (
                              <div key={sub.key} className="sub-option-row">
                                <button
                                  type="button"
                                  className={`speed-option ${activeSubtitle === sub.key ? "selected" : ""}`}
                                  onClick={() => {
                                    selectSubtitleOption(sub.key);
                                    setSettingsOpen(false);
                                  }}
                                >
                                  <span className="track-option-label">{sub.label}</span>
                                  {activeSubtitle === sub.key && <span className="speed-check">✓</span>}
                                </button>
                                {isOwner && sub.isCloud && (
                                  <button
                                    type="button"
                                    className="sub-delete-btn"
                                    title={`Delete ${sub.label}`}
                                    aria-label={`Delete ${sub.label}`}
                                    onClick={() => handleDeleteSubtitle(sub.id)}
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            ))}

                            {subtitleOptions.length === 0 && (
                              <div className="settings-info-block">
                                <p>No subtitle tracks found for this video.</p>
                              </div>
                            )}

                            <div className="sub-size-section">
                              <span className="sub-size-label">Text Size</span>
                              <div className="sub-size-row">
                                {SUBTITLE_SIZES.map((sz) => (
                                  <button
                                    key={sz.id}
                                    type="button"
                                    className={`sub-size-chip ${subtitleSize === sz.id ? "active" : ""}`}
                                    onClick={() => {
                                      setSubtitleSize(sz.id);
                                      localStorage.setItem("mediavault_subtitle_size", sz.id);
                                      showToast(`Subtitle size: ${sz.label}`);
                                    }}
                                  >
                                    {sz.label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {isOwner && (
                              <div className="sub-upload-wrap">
                                <input
                                  ref={subInputRef}
                                  type="file"
                                  accept=".vtt,.srt,text/vtt,application/x-subrip"
                                  hidden
                                  onChange={handleUploadSubtitle}
                                />
                                <button
                                  type="button"
                                  className="sub-upload-btn"
                                  disabled={subUploading}
                                  onClick={() => subInputRef.current?.click()}
                                >
                                  {subUploading ? "Uploading..." : "+ Add .srt / .vtt"}
                                </button>
                              </div>
                            )}
                          </>
                        )}

                        {settingsTab === "quality" && (
                          <>
                            <button
                              type="button"
                              className="settings-back"
                              onClick={() => setSettingsTab("main")}
                            >
                              ‹ Resolution
                            </button>
                            {tierLadder.length > 0 ? (
                              <>
                                <button
                                  type="button"
                                  className={`speed-option ${qualitySelection === "auto" ? "selected" : ""}`}
                                  onClick={() => {
                                    selectQualityOption("auto");
                                    setSettingsOpen(false);
                                  }}
                                >
                                  <span>Auto ({resolutionLabel})</span>
                                  {qualitySelection === "auto" && <span className="speed-check">✓</span>}
                                </button>
                                {tierLadder.map((tier) => {
                                  const label = formatTierLabel(tier);
                                  const isSelected = qualitySelection === tier;
                                  return (
                                    <button
                                      type="button"
                                      key={tier}
                                      className={`speed-option ${isSelected ? "selected" : ""}`}
                                      onClick={() => {
                                        selectQualityOption(tier);
                                        setSettingsOpen(false);
                                      }}
                                    >
                                      <span>{label}</span>
                                      {isSelected && <span className="speed-check">✓</span>}
                                    </button>
                                  );
                                })}
                              </>
                            ) : hlsLevels.length > 1 ? (
                              <>
                                <button
                                  type="button"
                                  className={`speed-option ${selectedLevel === -1 ? "selected" : ""}`}
                                  onClick={() => {
                                    changeHlsLevel(-1);
                                    setSettingsOpen(false);
                                  }}
                                >
                                  <span>Auto ({resolutionLabel})</span>
                                  {selectedLevel === -1 && <span className="speed-check">✓</span>}
                                </button>
                                {[...hlsLevels]
                                  .map((lvl, idx) => ({ lvl, idx }))
                                  .sort((a, b) => (b.lvl.height || 0) - (a.lvl.height || 0))
                                  .map(({ lvl, idx }) => (
                                    <button
                                      type="button"
                                      key={`${lvl.height}-${idx}`}
                                      className={`speed-option ${selectedLevel === idx ? "selected" : ""}`}
                                      onClick={() => {
                                        changeHlsLevel(idx);
                                        setSettingsOpen(false);
                                      }}
                                    >
                                      <span>{lvl.height}p</span>
                                      {selectedLevel === idx && <span className="speed-check">✓</span>}
                                    </button>
                                  ))}
                              </>
                            ) : (
                              <div className="settings-info-block">
                                <div className="speed-option selected">
                                  <span>{resolutionLabel}</span>
                                  <span className="speed-check">✓</span>
                                </div>
                                <p>
                                  {nativeSize.width
                                    ? `Streaming ${nativeSize.width}×${nativeSize.height} directly from cloud storage.`
                                    : "Detecting stream resolution..."}
                                </p>
                              </div>
                            )}
                          </>
                        )}

                        {settingsTab === "speed" && (
                          <>
                            <button
                              type="button"
                              className="settings-back"
                              onClick={() => setSettingsTab("main")}
                            >
                              ‹ Playback Speed
                            </button>
                            {SPEED_RATES.map((rate) => (
                              <button
                                type="button"
                                key={rate}
                                className={`speed-option ${speed === rate ? "selected" : ""}`}
                                onClick={() => {
                                  changeSpeed(rate);
                                  setSettingsOpen(false);
                                }}
                              >
                                <span>{rate === 1 ? "Normal" : `${rate}x`}</span>
                                {speed === rate && <span className="speed-check">✓</span>}
                              </button>
                            ))}
                          </>
                        )}

                        {settingsTab === "picture" && (
                          <>
                            <button
                              type="button"
                              className="settings-back"
                              onClick={() => setSettingsTab("main")}
                            >
                              ‹ Picture Mode
                            </button>
                            {PICTURE_PRESETS.map((preset) => (
                              <button
                                type="button"
                                key={preset.id}
                                className={`speed-option ${picturePreset === preset.id ? "selected" : ""}`}
                                onClick={() => {
                                  setPicturePreset(preset.id);
                                  showToast(`${preset.label} mode`);
                                  setSettingsOpen(false);
                                }}
                              >
                                <span>{preset.label}</span>
                                {picturePreset === preset.id && <span className="speed-check">✓</span>}
                              </button>
                            ))}
                          </>
                        )}

                        {settingsTab === "sleep" && (
                          <>
                            <button
                              type="button"
                              className="settings-back"
                              onClick={() => setSettingsTab("main")}
                            >
                              ‹ Sleep Timer
                            </button>
                            {SLEEP_OPTIONS.map((opt) => (
                              <button
                                type="button"
                                key={opt.id}
                                className={`speed-option ${sleepOption === opt.id ? "selected" : ""}`}
                                onClick={() => {
                                  handleSelectSleep(opt.id);
                                  setSettingsOpen(false);
                                }}
                              >
                                <span>{opt.label}</span>
                                {sleepOption === opt.id && <span className="speed-check">✓</span>}
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    className={`desktop-only ${theaterMode ? "active-icon" : ""}`}
                    onClick={() => setTheaterMode((prev) => !prev)}
                    title="Theater Mode (T)"
                    aria-label="Toggle theater mode"
                  >
                    <Icon name="theater" />
                  </button>

                  {pipSupported && (
                    <button
                      type="button"
                      className="desktop-only"
                      onClick={togglePiP}
                      title="Picture in Picture (P)"
                      aria-label="Picture in Picture"
                    >
                      <Icon name="pip" />
                    </button>
                  )}

                  <button
                    type="button"
                    className="fullscreen-button"
                    onClick={toggleFullscreen}
                    title="Fullscreen (F)"
                    aria-label="Toggle fullscreen"
                  >
                    <Icon name={fullscreen ? "exitFullscreen" : "fullscreen"} />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {(prevVideo || nextVideo || videoMeta?.description) && (
        <div className="cinema-details-bar">
          {videoMeta?.description && (
            <div className="cinema-description">
              <h3>About this video</h3>
              <p>{videoMeta.description}</p>
            </div>
          )}

          {(prevVideo || nextVideo) && (
            <div className="cinema-playlist-nav">
              {prevVideo && (
                <button
                  type="button"
                  className="playlist-nav-btn"
                  onClick={() => navigate(`/watch/${prevVideo.id}`)}
                >
                  ← {videoMeta?.category === "Series" ? "Prev Episode" : "Previous"}: {prevVideo.title}
                </button>
              )}
              {nextVideo && (
                <button
                  type="button"
                  className="playlist-nav-btn primary"
                  onClick={() => navigate(`/watch/${nextVideo.id}`)}
                >
                  {videoMeta?.category === "Series" ? "Next Episode" : "Next"}: {nextVideo.title} →
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="cinema-footer">
        <span>
          Desktop: Space/K Play · ←/→ Seek · 0-9 Jump · ↑/↓ Vol · C Captions · Z Fit · T Theater · P PiP · F Fullscreen · &lt;/&gt; Speed
        </span>
        <span>
          Mobile: Tap for controls · Double-tap sides ±10s · Lock button prevents accidental taps
        </span>
      </div>
    </div>
  );
}

export default VideoPlayer;
