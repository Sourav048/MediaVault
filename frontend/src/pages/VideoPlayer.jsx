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
  uploadVideoSubtitle,
  deleteVideoSubtitle,
} from "../services/api";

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

function getResolutionLabel(width, height) {
  if (!width || !height) return "Auto";
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);
  if (longSide >= 3800 || shortSide >= 2160) return "4K";
  if (longSide >= 2500 || shortSide >= 1440) return "1440p";
  if (longSide >= 1900 || shortSide >= 1080) return "1080p";
  if (longSide >= 1260 || shortSide >= 720) return "720p";
  if (longSide >= 840 || shortSide >= 480) return "480p";
  if (longSide >= 620 || shortSide >= 360) return "360p";
  return `${shortSide}p`;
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

function VideoPlayer({ videos = [], isOwner = false }) {
  const { id } = useParams();
  const navigate = useNavigate();

  const currentIndex = useMemo(
    () => videos.findIndex((v) => v.id === id),
    [videos, id]
  );
  const videoMeta = currentIndex >= 0 ? videos[currentIndex] : undefined;
  const prevVideo = currentIndex > 0 ? videos[currentIndex - 1] : null;
  const nextVideo =
    currentIndex >= 0 && currentIndex < videos.length - 1
      ? videos[currentIndex + 1]
      : null;

  const videoRef = useRef(null);
  const altAudioRef = useRef(null);
  const hlsRef = useRef(null);
  const containerRef = useRef(null);
  const subInputRef = useRef(null);
  const hideTimerRef = useRef(null);
  const tapTimerRef = useRef(null);
  const lastTapRef = useRef({ time: 0, side: null });
  const feedbackTimerRef = useRef(null);
  const resumeAppliedRef = useRef(false);
  const subtitleBlobUrlsRef = useRef([]);
  const usingAltAudioRef = useRef(false);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const lastActiveSubtitleRef = useRef("");

  const [status, setStatus] = useState("Loading video...");
  const [error, setError] = useState("");
  const [playbackMode, setPlaybackMode] = useState("");

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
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
  const [nativeSize, setNativeSize] = useState({ width: 0, height: 0 });
  const [hlsLevels, setHlsLevels] = useState([]);
  const [selectedLevel, setSelectedLevel] = useState(-1); // -1 = Auto

  // Sleep timer state
  const [sleepOption, setSleepOption] = useState("off");
  const [sleepRemainingSec, setSleepRemainingSec] = useState(0);

  // Audio & Subtitle track state
  const [cloudSubtitles, setCloudSubtitles] = useState([]);
  const [hlsSubtitles, setHlsSubtitles] = useState([]);
  const [activeSubtitle, setActiveSubtitle] = useState("off");
  const [subUploading, setSubUploading] = useState(false);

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

  const seek = useCallback(
    (amount) => {
      if (controlsLocked) return;
      const video = videoRef.current;
      if (!video) return;

      video.currentTime = Math.max(
        0,
        Math.min(video.duration || 0, video.currentTime + amount)
      );
      showToast(amount > 0 ? `+${amount}s` : `${amount}s`);
      resetHideTimer();
    },
    [controlsLocked, resetHideTimer, showToast]
  );

  const seekTo = useCallback(
    (targetTime) => {
      const video = videoRef.current;
      if (!video) return;
      video.currentTime = Math.max(0, Math.min(video.duration || 0, targetTime));
      resetHideTimer();
    },
    [resetHideTimer]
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
    if (
      event.target.closest(
        ".cinema-controls, .center-controls, .settings-popover, .lock-pill, .resume-pill"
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

  const fetchVttBlobUrl = useCallback(async (rawUrl) => {
    try {
      const res = await fetch(resolveCloudUrl(rawUrl));
      if (!res.ok) return "";
      const text = await res.text();
      const blob = new Blob([text], { type: "text/vtt" });
      const blobUrl = URL.createObjectURL(blob);
      subtitleBlobUrlsRef.current.push(blobUrl);
      return blobUrl;
    } catch {
      return "";
    }
  }, []);

  const syncTextTracks = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current && hlsSubtitles.length > 0) {
      if (String(activeSubtitle).startsWith("hls:")) {
        hlsRef.current.subtitleTrack = Number(String(activeSubtitle).slice(4));
      } else {
        hlsRef.current.subtitleTrack = -1;
      }
    }

    const tracks = video.textTracks;
    if (!tracks) return;
    const activeCloudIdx = cloudSubtitles.findIndex((s) => s.id === activeSubtitle);
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (hlsSubtitles.length === 0 && tracks.length === cloudSubtitles.length) {
        t.mode = i === activeCloudIdx ? "showing" : "disabled";
      } else {
        const activeSubObj = activeCloudIdx >= 0 ? cloudSubtitles[activeCloudIdx] : null;
        const matches =
          Boolean(activeSubObj) && t.label === (activeSubObj.label || "Subtitles");
        t.mode = matches ? "showing" : "disabled";
      }
    }
  }, [activeSubtitle, cloudSubtitles, hlsSubtitles]);

  useEffect(() => {
    syncTextTracks();
    const video = videoRef.current;
    const tracks = video?.textTracks;
    if (!tracks?.addEventListener) return;
    tracks.addEventListener("addtrack", syncTextTracks);
    return () => tracks.removeEventListener("addtrack", syncTextTracks);
  }, [syncTextTracks]);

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
        isCloud: isCloudId(id),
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
        setActiveAudio(option.key);
        showToast(`Audio: ${option.label}`);
        resetHideTimer();
        return;
      }

      if (option.type === "native" && video?.audioTracks) {
        for (let i = 0; i < video.audioTracks.length; i++) {
          video.audioTracks[i].enabled = i === option.index;
        }
        setActiveAudio(option.key);
        showToast(`Audio: ${option.label}`);
        resetHideTimer();
        return;
      }

      if (option.type === "cloud") {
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
          setActiveAudio(option.key);
          showToast(`Audio: ${option.label}`);
        } else {
          usingAltAudioRef.current = true;
          setAudioLoading(true);
          if (video) {
            video.muted = true;
          }
          setActiveAudio(option.key);
          setAltAudioSrc(resolveCloudUrl(option.url));
          showToast(`Loading audio: ${option.label}...`);
        }
        resetHideTimer();
      }
    },
    [resetHideTimer, showToast]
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
      if (isOwner && isCloudId(id)) {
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
        const blobUrl = await fetchVttBlobUrl(created.url);
        if (!blobUrl) {
          throw new Error("Could not load uploaded subtitle.");
        }
        setCloudSubtitles((prev) => [...prev, { ...created, blobUrl }]);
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
    [fetchVttBlobUrl, id, showToast]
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

  // Video DOM event bindings + auto-resume save/restore
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    resumeAppliedRef.current = false;
    const progressKey = `mediavault_progress_${id}`;

    const updateTime = () => {
      setCurrentTime(video.currentTime);
      if (video.duration > 15 && video.currentTime > 3) {
        if (video.duration - video.currentTime < 8) {
          localStorage.removeItem(progressKey);
        } else {
          localStorage.setItem(progressKey, String(Math.floor(video.currentTime)));
        }
      }
    };

    const updateMetadata = () => {
      const dur = video.duration || 0;
      setDuration(dur);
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

      if (!resumeAppliedRef.current && dur > 20) {
        resumeAppliedRef.current = true;
        const saved = Number(localStorage.getItem(progressKey) || 0);
        if (saved > 5 && saved < dur - 8) {
          video.currentTime = saved;
          setResumedFrom(saved);
        }
      }
    };

    const updateBuffered = () => {
      if (video.buffered && video.buffered.length > 0) {
        setBufferedEnd(video.buffered.end(video.buffered.length - 1));
      }
    };

    const onPlay = () => {
      setPlaying(true);
      setBuffering(false);
      scheduleHide(true);
    };

    const onPause = () => {
      setPlaying(false);
      setShowControls(true);
      clearTimeout(hideTimerRef.current);
    };

    const onEnded = () => {
      if (sleepOption === "end") {
        setSleepOption("off");
      }
      localStorage.removeItem(progressKey);
    };

    const onWaiting = () => setBuffering(true);
    const onCanPlay = () => setBuffering(false);

    const onVideoError = () => {
      if (!video.getAttribute("src")) return;
      const code = video.error?.code;
      const msg =
        code === 4
          ? "This video format or codec is not supported by your browser. Cloud playback requires browser-compatible formats such as MP4 (H.264/AAC) or WebM."
          : "Unable to play this video stream. Try reloading the page.";
      setError(msg);
      setStatus("Playback failed");
      setBuffering(false);
    };

    const onWebkitBeginFs = () => setFullscreen(true);
    const onWebkitEndFs = () => setFullscreen(false);

    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("durationchange", updateMetadata);
    video.addEventListener("loadedmetadata", updateMetadata);
    video.addEventListener("progress", updateBuffered);
    video.addEventListener("play", onPlay);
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
      video.removeEventListener("timeupdate", updateTime);
      video.removeEventListener("durationchange", updateMetadata);
      video.removeEventListener("loadedmetadata", updateMetadata);
      video.removeEventListener("progress", updateBuffered);
      video.removeEventListener("play", onPlay);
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
  }, [id, scheduleHide, sleepOption, syncTextTracks]);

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

      if (event.key >= "0" && event.key <= "9" && videoRef.current?.duration) {
        event.preventDefault();
        seekTo((Number(event.key) / 10) * videoRef.current.duration);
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

  // Load playback stream
  useEffect(() => {
    let cancelled = false;
    let sessionId = null;
    let sessionStopped = false;

    const stopSession = async () => {
      if (!sessionId || sessionStopped) return;
      sessionStopped = true;
      const currentSession = sessionId;
      sessionId = null;
      try {
        await deleteHlsSession(currentSession);
      } catch (err) {
        console.error("Could not stop HLS session:", err);
      }
    };

    const destroyPlayer = () => {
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
      subtitleBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      subtitleBlobUrlsRef.current = [];
    };

    const waitForPlaylist = async (url) => {
      for (let attempt = 1; attempt <= 60; attempt++) {
        if (cancelled) return false;
        setStatus(`Preparing compatible stream... (${attempt * 2}s)`);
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

    const playVideo = async () => {
      try {
        setStatus("Checking video compatibility...");
        setError("");
        setPlaybackMode("");
        setHlsLevels([]);
        setSelectedLevel(-1);
        setNativeSize({ width: 0, height: 0 });
        setResumedFrom(0);
        setCloudSubtitles([]);
        setHlsSubtitles([]);
        setActiveSubtitle("off");
        setCloudAudioTracks([]);
        setHlsAudioTracks([]);
        setNativeAudioTracks([]);
        setActiveAudio("default");
        setAltAudioSrc("");
        setAudioLoading(false);
        lastActiveSubtitleRef.current = "";

        const playback = await getPlaybackInfo(id);
        if (cancelled) return;

        if (Array.isArray(playback.audioTracks) && playback.audioTracks.length > 0) {
          setCloudAudioTracks(playback.audioTracks);
          const def =
            playback.audioTracks.find((t) => t.defaultTrack) || playback.audioTracks[0];
          if (def) {
            setActiveAudio(`cloud:${def.streamIndex}`);
          }
        }

        if (Array.isArray(playback.subtitles) && playback.subtitles.length > 0) {
          Promise.all(
            playback.subtitles.map(async (sub) => {
              const blobUrl = await fetchVttBlobUrl(sub.url);
              return blobUrl ? { ...sub, blobUrl } : null;
            })
          ).then((loadedSubs) => {
            if (cancelled) return;
            setCloudSubtitles(loadedSubs.filter(Boolean));
          });
        }

        const baseURL = window.location.origin;

        if (playback.action === "PLAY_ORIGINAL") {
          const streamUrl = new URL(playback.streamUrl, `${baseURL}/`).href;
          setPlaybackMode("Direct stream");
          setStatus("Ready to play");

          videoRef.current.src = streamUrl;
          videoRef.current.load();
          videoRef.current.play().catch(console.error);
          return;
        }

        setStatus("Preparing compatible stream...");
        const session = await startHlsPlayback(id);
        if (cancelled) {
          await deleteHlsSession(session.sessionId);
          return;
        }

        sessionId = session.sessionId;
        const playlistUrl = new URL(session.playlistUrl, `${baseURL}/`).href;
        setPlaybackMode("HLS adaptive");

        const ready = await waitForPlaylist(playlistUrl);
        if (cancelled || !ready) return;

        const video = videoRef.current;
        if (!video) return;

        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            maxBufferLength: 15,
            maxMaxBufferLength: 30,
          });
          hlsRef.current = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
            if (cancelled) return;
            setHlsLevels(data?.levels || []);
            setSelectedLevel(-1);
            if (Array.isArray(data?.audioTracks) && data.audioTracks.length > 0) {
              setHlsAudioTracks(
                data.audioTracks.map((t, idx) => ({
                  index: idx,
                  name: t.name,
                  lang: t.lang,
                }))
              );
              setActiveAudio(`hls:${hls.audioTrack >= 0 ? hls.audioTrack : 0}`);
            }
            if (Array.isArray(data?.subtitleTracks) && data.subtitleTracks.length > 0) {
              setHlsSubtitles(
                data.subtitleTracks.map((s, idx) => ({
                  index: idx,
                  name: s.name,
                  lang: s.lang,
                }))
              );
            }
            setStatus("Playing HLS stream");
            video.play().catch(console.error);
          });

          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_, data) => {
            if (cancelled) return;
            const list = data?.audioTracks || [];
            setHlsAudioTracks(
              list.map((t, idx) => ({
                index: idx,
                name: t.name,
                lang: t.lang,
              }))
            );
            if (list.length > 0 && hls.audioTrack >= 0) {
              setActiveAudio(`hls:${hls.audioTrack}`);
            }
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
            if (!data.fatal || cancelled) return;
            setError(`HLS error: ${data.type} - ${data.details}`);
            setStatus("Playback failed");
            destroyPlayer();
            stopSession();
          });

          hls.loadSource(playlistUrl);
          hls.attachMedia(video);
          setStatus("Loading HLS stream...");
          return;
        }

        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = playlistUrl;
          video.load();
          video.play().catch(console.error);
          setStatus("Playing native HLS stream");
          return;
        }

        throw new Error("Your browser does not support HLS playback.");
      } catch (err) {
        console.error("Playback error:", err);
        if (!cancelled) {
          setError(err.message);
          setStatus("Playback failed");
        }
        await stopSession();
      }
    };

    destroyPlayer();
    playVideo();

    return () => {
      cancelled = true;
      clearTimeout(hideTimerRef.current);
      clearTimeout(tapTimerRef.current);
      clearTimeout(feedbackTimerRef.current);
      destroyPlayer();
      stopSession();
    };
  }, [id, fetchVttBlobUrl]);

  const progress = duration ? (currentTime / duration) * 100 : 0;
  const bufferedProgress = duration
    ? Math.min(100, (bufferedEnd / duration) * 100)
    : 0;

  const resolutionLabel =
    selectedLevel >= 0 && hlsLevels[selectedLevel]
      ? `${hlsLevels[selectedLevel].height}p`
      : getResolutionLabel(nativeSize.width, nativeSize.height);

  const activeQualityText =
    hlsLevels.length > 1
      ? selectedLevel === -1
        ? `Auto (${resolutionLabel})`
        : resolutionLabel
      : nativeSize.height
        ? `${resolutionLabel} (${nativeSize.width}×${nativeSize.height})`
        : "Original";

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
          {videoMeta?.category && (
            <span className="playback-badge">{videoMeta.category}</span>
          )}
          {nativeSize.height > 0 && (
            <span className="playback-badge badge-quality">{resolutionLabel}</span>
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
        } ${fullscreen ? "cinema-fullscreen" : ""} ${
          pseudoFullscreen ? "cinema-pseudo-fullscreen" : ""
        } preset-${picturePreset}`}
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
          onClick={togglePlay}
        >
          {cloudSubtitles.map((sub) => (
            <track
              key={sub.id}
              kind="subtitles"
              label={sub.label || "Subtitles"}
              srcLang={sub.language || "und"}
              src={sub.blobUrl}
            />
          ))}
        </video>

        <audio
          ref={altAudioRef}
          src={altAudioSrc || undefined}
          preload="auto"
          style={{ display: "none" }}
        />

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
          <button
            type="button"
            className="resume-pill"
            onClick={() => {
              seekTo(0);
              setResumedFrom(0);
              localStorage.removeItem(`mediavault_progress_${id}`);
              showToast("Restarted");
            }}
          >
            Resumed at {formatTime(resumedFrom)} · Start over
          </button>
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
            <div><strong>Resolution:</strong> {nativeSize.width ? `${nativeSize.width}×${nativeSize.height} (${resolutionLabel})` : "Detecting..."}</div>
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
              -10s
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
              +10s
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
                {nativeSize.height > 0 && (
                  <span className="top-chip">{resolutionLabel}</span>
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
                  max={duration || 0}
                  step="0.1"
                  value={Math.min(currentTime, duration || 0)}
                  style={{
                    "--progress": `${progress}%`,
                    "--buffered": `${bufferedProgress}%`,
                  }}
                  onMouseMove={(e) => {
                    if (!duration) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pct = Math.max(
                      0,
                      Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)
                    );
                    setHoverSeek({ percent: pct, time: (pct / 100) * duration });
                  }}
                  onMouseLeave={() => setHoverSeek(null)}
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

                  <input
                    className="volume-slider desktop-only"
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={volume}
                    onChange={(e) => changeVolume(e.target.value)}
                    aria-label="Volume"
                  />

                  <span className="time-display">
                    {formatTime(currentTime)} / {formatTime(duration)}
                  </span>
                </div>

                <div className="control-group control-right">
                  {(subtitleOptions.length > 0 || (isOwner && isCloudId(id))) && (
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
                        {nativeSize.height > 0 ? resolutionLabel : `${speed}x`}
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

                            {isOwner && isCloudId(id) && (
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
                            {hlsLevels.length > 1 ? (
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
                                {hlsLevels.map((lvl, idx) => (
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
                                  <span>Original · {resolutionLabel}</span>
                                  <span className="speed-check">✓</span>
                                </div>
                                <p>
                                  {nativeSize.width
                                    ? `Streaming native ${nativeSize.width}×${nativeSize.height} directly from cloud storage.`
                                    : "Direct original cloud stream."}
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
                  ← Previous: {prevVideo.title}
                </button>
              )}
              {nextVideo && (
                <button
                  type="button"
                  className="playlist-nav-btn primary"
                  onClick={() => navigate(`/watch/${nextVideo.id}`)}
                >
                  Next: {nextVideo.title} →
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
