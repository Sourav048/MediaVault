import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Hls from "hls.js";

import {
  getPlaybackInfo,
  startHlsPlayback,
  deleteHlsSession,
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

const SPEED_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function VideoPlayer({ videos = [] }) {
  const { id } = useParams();
  const videoMeta = videos.find((v) => v.id === id);

  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const containerRef = useRef(null);
  const hideTimerRef = useRef(null);
  const tapTimerRef = useRef(null);
  const lastTapRef = useRef({ time: 0, side: null });
  const seekFeedbackTimerRef = useRef(null);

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
  const [showControls, setShowControls] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState("");

  const pipSupported =
    typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled);

  const scheduleHide = useCallback((isPlayingNow) => {
    clearTimeout(hideTimerRef.current);
    if (isPlayingNow) {
      hideTimerRef.current = setTimeout(() => {
        setShowControls(false);
        setSpeedMenuOpen(false);
      }, 3000);
    }
  }, []);

  const resetHideTimer = useCallback(() => {
    setShowControls(true);
    const isPlayingNow = Boolean(videoRef.current && !videoRef.current.paused);
    scheduleHide(isPlayingNow);
  }, [scheduleHide]);

  const showSeekHint = useCallback((label) => {
    setSeekFeedback(label);
    clearTimeout(seekFeedbackTimerRef.current);
    seekFeedbackTimerRef.current = setTimeout(() => setSeekFeedback(""), 700);
  }, []);

  const togglePlay = useCallback(() => {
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
  }, [scheduleHide]);

  const seek = useCallback(
    (amount) => {
      const video = videoRef.current;
      if (!video) return;

      video.currentTime = Math.max(
        0,
        Math.min(video.duration || 0, video.currentTime + amount)
      );
      showSeekHint(amount > 0 ? `+${amount}s` : `${amount}s`);
      resetHideTimer();
    },
    [resetHideTimer, showSeekHint]
  );

  const changeVolume = useCallback((value) => {
    const video = videoRef.current;
    if (!video) return;

    const nextVolume = Math.max(0, Math.min(1, Number(value)));
    video.volume = nextVolume;
    setVolume(nextVolume);

    video.muted = nextVolume === 0;
    setMuted(nextVolume === 0);
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    video.muted = !video.muted;
    setMuted(video.muted);
    resetHideTimer();
  }, [resetHideTimer]);

  const changeSpeed = useCallback(
    (value) => {
      const nextSpeed = Number(value);
      if (videoRef.current) {
        videoRef.current.playbackRate = nextSpeed;
      }
      setSpeed(nextSpeed);
      resetHideTimer();
    },
    [resetHideTimer]
  );

  const toggleLoop = useCallback(() => {
    const video = videoRef.current;
    setLoop((prev) => {
      const next = !prev;
      if (video) video.loop = next;
      return next;
    });
    resetHideTimer();
  }, [resetHideTimer]);

  const toggleFitMode = useCallback(() => {
    setFitMode((prev) => (prev === "contain" ? "cover" : "contain"));
    resetHideTimer();
  }, [resetHideTimer]);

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
        // iOS Safari native video fullscreen fallback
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
          // Orientation lock is optional and requires supported browser/PWA
        }
      }
    } catch (err) {
      if (video && typeof video.webkitEnterFullscreen === "function") {
        try {
          video.webkitEnterFullscreen();
          return;
        } catch {
          // Fall back to viewport-fill theater mode
        }
      }
      console.error("Fullscreen fallback:", err);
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
    if (event.target.closest(".cinema-controls, .center-controls, .speed-dropdown")) {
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
          setSpeedMenuOpen(false);
        }
        return next;
      });
    }, 220);
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const updateTime = () => setCurrentTime(video.currentTime);
    const updateDuration = () => setDuration(video.duration || 0);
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
    video.addEventListener("durationchange", updateDuration);
    video.addEventListener("loadedmetadata", updateDuration);
    video.addEventListener("progress", updateBuffered);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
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
      video.removeEventListener("durationchange", updateDuration);
      video.removeEventListener("loadedmetadata", updateDuration);
      video.removeEventListener("progress", updateBuffered);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("error", onVideoError);
      video.removeEventListener("webkitbeginfullscreen", onWebkitBeginFs);
      video.removeEventListener("webkitendfullscreen", onWebkitEndFs);

      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
    };
  }, [scheduleHide]);

  useEffect(() => {
    const handleKeyboard = (event) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement ||
        event.target instanceof HTMLTextAreaElement
      ) {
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

        case "p":
          if (pipSupported) togglePiP();
          break;

        case "z":
          toggleFitMode();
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

    return () => {
      window.removeEventListener("keydown", handleKeyboard);
    };
  }, [
    volume,
    speed,
    pipSupported,
    togglePlay,
    seek,
    changeVolume,
    toggleMute,
    toggleFullscreen,
    togglePiP,
    toggleFitMode,
    changeSpeed,
  ]);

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

      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.removeAttribute("src");
        videoRef.current.load();
      }
    };

    const waitForPlaylist = async (url) => {
      for (let attempt = 1; attempt <= 60; attempt++) {
        if (cancelled) return false;

        setStatus(`Preparing compatible stream... (${attempt * 2}s)`);

        try {
          const response = await fetch(url, {
            cache: "no-store",
          });

          if (response.ok) return true;

          if (response.status !== 503) {
            throw new Error("Stream preparation failed.");
          }
        } catch (err) {
          if (err.name !== "TypeError") {
            throw err;
          }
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

        const playback = await getPlaybackInfo(id);

        if (cancelled) return;

        const baseURL = window.location.origin;

        if (playback.action === "PLAY_ORIGINAL") {
          const streamUrl = new URL(
            playback.streamUrl,
            `${baseURL}/`
          ).href;

          setPlaybackMode("Original file");
          setStatus("Playing original video");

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

        const playlistUrl = new URL(
          session.playlistUrl,
          `${baseURL}/`
        ).href;

        setPlaybackMode("HLS streaming");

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

          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (cancelled) return;

            setStatus("Playing HLS stream");
            video.play().catch(console.error);
          });

          hls.on(Hls.Events.ERROR, (event, data) => {
            console.error("HLS playback error:", data);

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
      clearTimeout(seekFeedbackTimerRef.current);

      destroyPlayer();
      stopSession();
    };
  }, [id]);

  const progress = duration
    ? (currentTime / duration) * 100
    : 0;
  const bufferedProgress = duration
    ? Math.min(100, (bufferedEnd / duration) * 100)
    : 0;

  return (
    <div className="cinema-page">
      <div className="cinema-heading">
        <div>
          <Link to="/" className="cinema-back-link">
            ← Back to Library
          </Link>
          <span className="cinema-eyebrow">
            MEDIAVAULT PLAYER
          </span>

          <h1>{videoMeta?.title || "Now Playing"}</h1>

          <p>{status}</p>
        </div>

        <div className="cinema-badges">
          {videoMeta?.category && (
            <span className="playback-badge">{videoMeta.category}</span>
          )}
          {playbackMode && (
            <span className="playback-badge">{playbackMode}</span>
          )}
        </div>
      </div>

      {error && (
        <div className="cinema-error">
          {error}
        </div>
      )}

      <div
        ref={containerRef}
        className={`cinema-player ${
          showControls ? "controls-visible" : "controls-hidden"
        } ${fullscreen ? "cinema-fullscreen" : ""} ${
          pseudoFullscreen ? "cinema-pseudo-fullscreen" : ""
        }`}
        onMouseMove={resetHideTimer}
        onMouseLeave={() => {
          if (playing) {
            setShowControls(false);
            setSpeedMenuOpen(false);
          }
        }}
        onTouchEnd={handleTouchSurface}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          loop={loop}
          className={fitMode === "cover" ? "video-fit-cover" : ""}
          onClick={togglePlay}
        />

        {seekFeedback && (
          <div className="seek-feedback" aria-live="polite">
            {seekFeedback}
          </div>
        )}

        {buffering && playing && (
          <div className="player-buffering" aria-label="Buffering">
            Buffering...
          </div>
        )}

        <div className={`center-controls ${!playing || showControls ? "visible" : ""}`}>
          <button
            type="button"
            className="center-skip mobile-only"
            onClick={() => seek(-10)}
            aria-label="Back 10 seconds"
          >
            -10s
          </button>

          {!playing && (
            <button
              type="button"
              className="center-play"
              onClick={togglePlay}
              aria-label="Play video"
            >
              ▶
            </button>
          )}

          <button
            type="button"
            className="center-skip mobile-only"
            onClick={() => seek(10)}
            aria-label="Forward 10 seconds"
          >
            +10s
          </button>
        </div>

        <div className="cinema-overlay">
          <div className="cinema-top">
            <span>{videoMeta?.title || "MEDIAVAULT"}</span>
            <span>{playbackMode}</span>
          </div>

          <div className="cinema-controls">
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
              onChange={(e) => {
                if (videoRef.current) {
                  videoRef.current.currentTime = Number(
                    e.target.value
                  );
                }
                resetHideTimer();
              }}
              aria-label="Seek"
            />

            <div className="control-row">
              <div className="control-group control-left">
                <button
                  type="button"
                  onClick={togglePlay}
                  title="Play/Pause (Space)"
                  aria-label="Play or pause"
                >
                  {playing ? "Ⅱ" : "▶"}
                </button>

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
                  {muted || volume === 0 ? "🔇" : "🔊"}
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
                <button
                  type="button"
                  className={`pill-control ${loop ? "active" : ""}`}
                  onClick={toggleLoop}
                  title="Loop video"
                  aria-label="Toggle loop"
                  aria-pressed={loop}
                >
                  ↻
                </button>

                <button
                  type="button"
                  className={`pill-control ${fitMode === "cover" ? "active" : ""}`}
                  onClick={toggleFitMode}
                  title="Zoom / Fit screen (Z)"
                  aria-label="Toggle video fit"
                  aria-pressed={fitMode === "cover"}
                >
                  {fitMode === "cover" ? "Fit" : "Fill"}
                </button>

                <div
                  className="speed-control"
                  onBlur={(event) => {
                    if (
                      !event.currentTarget.contains(
                        event.relatedTarget
                      )
                    ) {
                      setSpeedMenuOpen(false);
                    }
                  }}
                >
                  <button
                    type="button"
                    className={`speed-trigger ${
                      speedMenuOpen ? "active" : ""
                    }`}
                    onClick={() => {
                      setSpeedMenuOpen((previous) => !previous);
                      resetHideTimer();
                    }}
                    aria-label="Playback speed"
                    aria-expanded={speedMenuOpen}
                  >
                    {speed === 1 ? "1x" : `${speed}x`}
                    <span className="speed-chevron">⌄</span>
                  </button>

                  {speedMenuOpen && (
                    <div className="speed-dropdown">
                      <span className="speed-heading">
                        PLAYBACK SPEED
                      </span>

                      {SPEED_RATES.map((rate) => (
                        <button
                          type="button"
                          key={rate}
                          className={`speed-option ${
                            speed === rate ? "selected" : ""
                          }`}
                          onClick={() => {
                            changeSpeed(rate);
                            setSpeedMenuOpen(false);
                          }}
                        >
                          <span>
                            {rate === 1 ? "Normal" : `${rate}x`}
                          </span>

                          {speed === rate && (
                            <span className="speed-check">
                              ✓
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {pipSupported && (
                  <button
                    type="button"
                    className="desktop-only"
                    onClick={togglePiP}
                    title="Picture in Picture (P)"
                    aria-label="Picture in Picture"
                  >
                    ▣
                  </button>
                )}

                <button
                  type="button"
                  className="fullscreen-button"
                  onClick={toggleFullscreen}
                  title="Fullscreen (F)"
                  aria-label="Toggle fullscreen"
                >
                  {fullscreen ? "🗗" : "⛶"}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {videoMeta?.description && (
        <div className="cinema-description">
          <h3>About this video</h3>
          <p>{videoMeta.description}</p>
        </div>
      )}

      <div className="cinema-footer">
        <span>
          Desktop: Space/K Play · ←/→ or J/L Seek · ↑/↓ Volume · Z Fill · P PiP · F Fullscreen · M Mute
        </span>
        <span>
          Mobile: Tap for controls · Double-tap sides to seek ±10s
        </span>
      </div>
    </div>
  );
}

export default VideoPlayer;
