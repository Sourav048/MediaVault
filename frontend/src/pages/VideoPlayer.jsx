import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import Hls from "hls.js";

import {
  getPlaybackInfo,
  startHlsPlayback,
  deleteHlsSession,
} from "../services/api";

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "00:00";

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function VideoPlayer() {
  const { id } = useParams();

  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const containerRef = useRef(null);
  const hideTimerRef = useRef(null);

  const [status, setStatus] = useState("Loading video...");
  const [error, setError] = useState("");
  const [playbackMode, setPlaybackMode] = useState("");

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [showControls, setShowControls] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);

  const resetHideTimer = () => {
    setShowControls(true);
    clearTimeout(hideTimerRef.current);

    if (playing) {
      hideTimerRef.current = setTimeout(() => {
        setShowControls(false);
        setSpeedMenuOpen(false);
      }, 3000);
    }
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      video.play().catch(console.error);
    } else {
      video.pause();
    }
  };

  const seek = (amount) => {
    const video = videoRef.current;
    if (!video) return;

    video.currentTime = Math.max(
      0,
      Math.min(video.duration || 0, video.currentTime + amount)
    );
  };

  const changeVolume = (value) => {
    const video = videoRef.current;
    if (!video) return;

    const nextVolume = Number(value);

    video.volume = nextVolume;
    setVolume(nextVolume);

    video.muted = nextVolume === 0;
    setMuted(nextVolume === 0);
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;

    video.muted = !video.muted;
    setMuted(video.muted);
  };

  const changeSpeed = (value) => {
    const nextSpeed = Number(value);

    if (videoRef.current) {
      videoRef.current.playbackRate = nextSpeed;
    }

    setSpeed(nextSpeed);
  };

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;

    try {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.error("Fullscreen error:", err);
    }
  };

  const togglePiP = async () => {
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
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const updateTime = () => setCurrentTime(video.currentTime);
    const updateDuration = () => setDuration(video.duration || 0);

    const onPlay = () => setPlaying(true);

    const onPause = () => {
      setPlaying(false);
      setShowControls(true);
    };

    const onVideoError = () => {
      if (!video.getAttribute("src")) return;
      const code = video.error?.code;
      const msg =
        code === 4
          ? "This video format or codec is not supported by your browser. Cloud playback requires browser-compatible formats such as MP4 (H.264/AAC) or WebM."
          : "Unable to play this video stream. Try reloading the page.";
      setError(msg);
      setStatus("Playback failed");
    };

    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("durationchange", updateDuration);
    video.addEventListener("loadedmetadata", updateDuration);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("error", onVideoError);

    const onFullscreenChange = () => {
      setFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener("fullscreenchange", onFullscreenChange);

    return () => {
      video.removeEventListener("timeupdate", updateTime);
      video.removeEventListener("durationchange", updateDuration);
      video.removeEventListener("loadedmetadata", updateDuration);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("error", onVideoError);

      document.removeEventListener(
        "fullscreenchange",
        onFullscreenChange
      );
    };
  }, []);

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
          event.preventDefault();
          seek(-10);
          break;

        case "arrowright":
          event.preventDefault();
          seek(10);
          break;

        case "arrowup":
          event.preventDefault();
          changeVolume(Math.min(1, volume + 0.05));
          break;

        case "arrowdown":
          event.preventDefault();
          changeVolume(Math.max(0, volume - 0.05));
          break;

        case "m":
          toggleMute();
          break;

        case "f":
          toggleFullscreen();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyboard);

    return () => {
      window.removeEventListener("keydown", handleKeyboard);
    };
  }, [volume]);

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

      destroyPlayer();
      stopSession();
    };
  }, [id]);

  const progress = duration
    ? (currentTime / duration) * 100
    : 0;

  return (
    <div className="cinema-page">
      <div className="cinema-heading">
        <div>
          <span className="cinema-eyebrow">
            MEDIAVAULT PLAYER
          </span>

          <h1>Now Playing</h1>

          <p>{status}</p>
        </div>

        {playbackMode && (
          <span className="playback-badge">
            {playbackMode}
          </span>
        )}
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
        } ${fullscreen ? "cinema-fullscreen" : ""}`}
        onMouseMove={resetHideTimer}
        onMouseLeave={() => {
          if (playing) {
            setShowControls(false);
            setSpeedMenuOpen(false);
          }
        }}
        onTouchStart={resetHideTimer}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          onClick={togglePlay}
        />

        {!playing && (
          <button
            className="center-play"
            onClick={togglePlay}
            aria-label="Play video"
          >
            ▶
          </button>
        )}

        <div className="cinema-overlay">
          <div className="cinema-top">
            <span>MEDIAVAULT</span>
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
              }}
              onChange={(e) => {
                if (videoRef.current) {
                  videoRef.current.currentTime = Number(
                    e.target.value
                  );
                }
              }}
              aria-label="Seek"
            />

            <div className="control-row">
              <div className="control-group">
                <button
                  onClick={togglePlay}
                  title="Play/Pause (Space)"
                  aria-label="Play or pause"
                >
                  {playing ? "Ⅱ" : "▶"}
                </button>

                <button
                  className="skip-button"
                  onClick={() => seek(-10)}
                  title="Back 10 seconds"
                  aria-label="Back 10 seconds"
                >
                  <svg viewBox="0 0 36 36" aria-hidden="true">
                    <path d="M9 9H3V3" />
                    <path d="M4 9a14 14 0 1 1-1 12" />
                    <text x="18" y="21">10</text>
                  </svg>
                </button>

                <button
                  className="skip-button"
                  onClick={() => seek(10)}
                  title="Forward 10 seconds"
                  aria-label="Forward 10 seconds"
                >
                  <svg viewBox="0 0 36 36" aria-hidden="true">
                    <path d="M27 9h6V3" />
                    <path d="M32 9a14 14 0 1 0 1 12" />
                    <text x="18" y="21">10</text>
                  </svg>
                </button>

                <button
                  onClick={toggleMute}
                  title="Mute (M)"
                  aria-label="Toggle mute"
                >
                  {muted || volume === 0 ? "🔇" : "🔊"}
                </button>

                <input
                  className="volume-slider"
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

              <div className="control-group">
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
                    className={`speed-trigger ${
                      speedMenuOpen ? "active" : ""
                    }`}
                    onClick={() =>
                      setSpeedMenuOpen((previous) => !previous)
                    }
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

                      {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(
                        (rate) => (
                          <button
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
                        )
                      )}
                    </div>
                  )}
                </div>

                <button
                  onClick={togglePiP}
                  title="Picture in Picture"
                  aria-label="Picture in Picture"
                >
                  ▣
                </button>

                <button
                  onClick={toggleFullscreen}
                  title="Fullscreen (F)"
                  aria-label="Toggle fullscreen"
                >
                  ⛶
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="cinema-footer">

        <span>
          Shortcuts: Space Play/Pause · ← → Seek · F Fullscreen · M Mute
        </span>
      </div>
    </div>
  );
}

export default VideoPlayer;