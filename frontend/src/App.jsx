import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Routes, Route, NavLink, Link, useLocation, useSearchParams } from "react-router-dom";

import {
  getAllVideos,
  getAllFolders,
  registerFolder,
  deleteFolder,
  scanVideos,
  deleteVideo,
  uploadCloudVideo,
  verifyOwnerKey,
  getThumbnailUrl,
  getCloudStorageInfo,
  updateCloudStorageQuota,
  getLocalStorageInfo,
  updateLocalStorageQuota,
  updateCloudVideoMetadata,
  saveCloudWatchProgress,
  toggleCloudWatchlist,
  searchOnlineMetadata,
  getVideoSubtitles,
  uploadVideoSubtitle,
  deleteVideoSubtitle,
} from "./services/api";

import "./App.css";

const VideoPlayer = lazy(() => import("./pages/VideoPlayer"));

function formatCloudBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let scaled = value;
  let idx = 0;
  while (scaled >= 1024 && idx < units.length - 1) {
    scaled /= 1024;
    idx++;
  }
  const decimals = idx >= 3 ? 2 : idx >= 2 ? 1 : 0;
  return `${scaled.toFixed(decimals)} ${units[idx]}`;
}

function formatDurationShort(seconds) {
  const total = Math.floor(Number(seconds) || 0);
  if (!Number.isFinite(total) || total <= 0) return "";
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${secs}s`;
}

function formatTimestampShort(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatQualityBadge(height, width) {
  const h = Number(height) || 0;
  const w = Number(width) || 0;
  if (h >= 2000 || w >= 3600) return "4K";
  if (h >= 1000 || w >= 1800) return "1080p";
  if (h >= 680 || w >= 1200) return "720p";
  if (h >= 440) return "480p";
  if (h > 0) return `${h}p`;
  return "";
}

function cleanMediaFilename(filename) {
  const base = String(filename || "").replace(/\.[^.]+$/, "");
  const epMatch = base.match(/^(.*?)[.\s_-]+[Ss](\d{1,2})[Ee](\d{1,3})\b/) ||
    base.match(/^(.*?)[.\s_-]+(\d{1,2})x(\d{1,2})\b/);

  let rawTitle = base;
  let seriesTitle = "";
  let seasonNumber = null;
  let episodeNumber = null;
  let category = "Movies";

  if (epMatch) {
    seriesTitle = epMatch[1].replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
    seasonNumber = Number(epMatch[2]);
    episodeNumber = Number(epMatch[3]);
    category = "Series";
    rawTitle = `${seriesTitle} S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`;
  }

  let releaseYear = null;
  const yearMatch = base.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearMatch) {
    const parsedYear = Number(yearMatch[1]);
    if (parsedYear >= 1900 && parsedYear <= 2100) {
      releaseYear = parsedYear;
    }
  }

  if (!epMatch) {
    let cleaned = base
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[._]+/g, " ");
    const cutoff = cleaned.search(/\b(19\d{2}|20\d{2}|2160p|1080p|720p|480p|4k|uhd|hdr|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdrip|dvdrip|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|yts|rarbg|yify)\b/i);
    if (cutoff > 2) {
      cleaned = cleaned.slice(0, cutoff);
    }
    cleaned = cleaned.replace(/[-–]+$/g, "").replace(/\s+/g, " ").trim();
    if (cleaned.length >= 2) {
      rawTitle = cleaned;
    } else {
      rawTitle = base.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim() || base;
    }
  }

  return {
    title: rawTitle,
    seriesTitle,
    seasonNumber,
    episodeNumber,
    releaseYear,
    category,
  };
}

function getSeriesGroupKey(video) {
  if (video.seriesTitle && video.seriesTitle.trim()) return video.seriesTitle.trim();
  const parsed = cleanMediaFilename(video.title || video.originalFilename || "");
  if (parsed.seriesTitle) return parsed.seriesTitle;
  return String(video.title || "Untitled Series")
    .replace(/\bS\d{1,2}E\d{1,3}\b.*$/i, "")
    .replace(/\bSeason\s+\d+.*$/i, "")
    .trim() || "Untitled Series";
}

function getSavedProgressSeconds(video) {
  if (!video) return 0;
  const serverSec = Number(video.watchProgressSeconds || 0);
  const localSec = Number(localStorage.getItem(`mediavault_progress_${video.id}`) || 0);
  return Math.max(serverSec, localSec);
}

function readLocalWatchlistIds() {
  try {
    const raw = JSON.parse(localStorage.getItem("mediavault_watchlist") || "[]");
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function UiIcon({ name, size = 18, className = "" }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className: className ? `ui-icon ${className}` : "ui-icon",
    "aria-hidden": "true",
  };

  switch (name) {
    case "home":
      return (
        <svg {...common}>
          <path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
        </svg>
      );
    case "film":
      return (
        <svg {...common}>
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <path d="M7 4v16M17 4v16M2 9h5M2 15h5M17 9h5M17 15h5" />
        </svg>
      );
    case "tv":
      return (
        <svg {...common}>
          <rect x="2" y="7" width="20" height="14" rx="2" />
          <path d="M16 2l-4 5-4-5" />
        </svg>
      );
    case "bookmark":
      return (
        <svg {...common}>
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "folder":
      return (
        <svg {...common}>
          <path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="M21 21l-4.35-4.35" />
        </svg>
      );
    case "play":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M7 4.5v15l12-7.5-12-7.5z" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="M20 6L9 17l-5-5" />
        </svg>
      );
    case "close":
      return (
        <svg {...common}>
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
      );
    case "edit":
      return (
        <svg {...common}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      );
    case "trash":
      return (
        <svg {...common}>
          <path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
        </svg>
      );
    case "sparkles":
      return (
        <svg {...common}>
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case "unlock":
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 7.6-1.7" />
        </svg>
      );
    case "alert":
      return (
        <svg {...common}>
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <path d="M12 9v4M12 17h.01" />
        </svg>
      );
    case "library":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="6" height="16" rx="1" />
          <rect x="10" y="4" width="6" height="16" rx="1" />
          <path d="M17 5l4 14" />
        </svg>
      );
    case "menu":
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      );
    default:
      return null;
  }
}

function SmartThumbnail({ src, alt }) {
  const [imageState, setImageState] = useState({ src: "", hidden: false, isPortrait: false });

  if (!src) return null;
  const hidden = imageState.src === src && imageState.hidden;
  const isPortrait = imageState.src === src && imageState.isPortrait;
  if (hidden) return null;

  return (
    <>
      {isPortrait && (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          className="video-thumbnail-backdrop"
          loading="lazy"
        />
      )}
      <img
        src={src}
        alt={alt}
        className={`video-thumbnail-image ${isPortrait ? "is-portrait" : ""}`}
        loading="lazy"
        onLoad={(e) => {
          const { naturalWidth, naturalHeight } = e.currentTarget;
          if (naturalWidth > 0 && naturalHeight > naturalWidth * 1.08) {
            setImageState({ src, hidden: false, isPortrait: true });
          }
        }}
        onError={() => setImageState({ src, hidden: true, isPortrait: false })}
      />
    </>
  );
}

function VideoCard({
  video,
  index,
  onRemove,
  onEdit,
  onToggleWatchlist,
  inWatchlist,
  onDismissProgress,
  showResumeMeta = false,
  isOwner,
}) {
  const gradients = [
    "gradient-purple",
    "gradient-blue",
    "gradient-pink",
    "gradient-orange",
    "gradient-green",
  ];
  const thumbnailUrl = getThumbnailUrl(video);
  const qualityBadge = formatQualityBadge(video.videoHeight, video.videoWidth);
  const durationBadge = formatDurationShort(video.durationSeconds);
  const savedProgress = getSavedProgressSeconds(video);
  const totalDur = Number(video.durationSeconds || 0);
  const progressPct =
    totalDur > 15 && savedProgress > 3
      ? Math.min(100, Math.round((savedProgress / totalDur) * 100))
      : savedProgress > 5
        ? 18
        : 0;

  const metaParts = [];
  if (video.category === "Series" && (video.seasonNumber || video.episodeNumber)) {
    const s = video.seasonNumber ? `S${video.seasonNumber}` : "";
    const e = video.episodeNumber ? `E${video.episodeNumber}` : "";
    metaParts.push(`${s}${e}`);
  } else if (video.releaseYear) {
    metaParts.push(String(video.releaseYear));
  }
  metaParts.push(video.category || "Uncategorized");
  if (video.size > 0) metaParts.push(formatCloudBytes(video.size));

  return (
    <article className="video-card">
      <div className="video-card-media">
        <Link to={`/watch/${video.id}`} className="video-card-link">
          <div className={`video-thumbnail ${gradients[index % gradients.length]}`}>
            <SmartThumbnail src={thumbnailUrl} alt={video.title} />
            <div className="thumbnail-vignette" aria-hidden="true" />

            <span className="play-icon" aria-hidden="true">
              <UiIcon name="play" size={18} />
            </span>

            <span className="thumbnail-category">
              {video.category || "Video"}
            </span>

            {(qualityBadge || durationBadge) && (
              <div className="thumbnail-badges-right">
                {qualityBadge && <span className="thumb-badge quality">{qualityBadge}</span>}
                {durationBadge && <span className="thumb-badge">{durationBadge}</span>}
              </div>
            )}

            {progressPct > 0 && (
              <div className="thumbnail-progress-track" aria-hidden="true">
                <div className="thumbnail-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
            )}
          </div>
        </Link>

        <button
          type="button"
          className={`watchlist-pill ${inWatchlist ? "active" : ""}`}
          onClick={() => onToggleWatchlist(video)}
          title={inWatchlist ? "Remove from My List" : "Add to My List"}
          aria-label={inWatchlist ? "Remove from My List" : "Add to My List"}
        >
          <UiIcon name={inWatchlist ? "check" : "plus"} size={14} />
        </button>

        {showResumeMeta && onDismissProgress && (
          <button
            type="button"
            className="dismiss-progress-btn"
            onClick={() => onDismissProgress(video)}
            title="Clear from Continue Watching"
            aria-label="Clear from Continue Watching"
          >
            <UiIcon name="close" size={13} />
          </button>
        )}
      </div>

      <Link to={`/watch/${video.id}`} className="video-card-link">
        <div className="video-info">
          <h3 title={video.title}>{video.title}</h3>
          <p className="video-meta-line">
            {showResumeMeta && savedProgress > 5
              ? totalDur > savedProgress
                ? `Resume · ${formatDurationShort(totalDur - savedProgress)} left`
                : `Resume at ${formatTimestampShort(savedProgress)}`
              : metaParts.join(" · ")}
          </p>
        </div>
      </Link>

      {isOwner && (
        <div className="card-owner-actions">
          {onEdit && (
            <button
              type="button"
              className="edit-video-button"
              onClick={() => onEdit(video)}
              title="Edit details & poster"
            >
              <UiIcon name="edit" size={13} />
              <span>Edit</span>
            </button>
          )}
          <button
            type="button"
            className="remove-video-button"
            onClick={() => onRemove(video)}
            title="Remove from library"
          >
            <UiIcon name="trash" size={13} />
            <span>Remove</span>
          </button>
        </div>
      )}
    </article>
  );
}

function sortVideosList(list, sortBy) {
  const copy = [...list];
  switch (sortBy) {
    case "title_asc":
      return copy.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
    case "title_desc":
      return copy.sort((a, b) => (b.title || "").localeCompare(a.title || ""));
    case "size_desc":
      return copy.sort((a, b) => Number(b.size || 0) - Number(a.size || 0));
    case "year_desc":
      return copy.sort((a, b) => Number(b.releaseYear || 0) - Number(a.releaseYear || 0));
    case "newest":
    default:
      return copy.sort((a, b) => new Date(b.addedAt || 0) - new Date(a.addedAt || 0));
  }
}

function buildSeriesShows(videos) {
  const groups = new Map();
  videos.forEach((v) => {
    const key = getSeriesGroupKey(v);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(v);
  });

  return Array.from(groups.entries())
    .map(([name, episodes]) => {
      const sorted = [...episodes].sort((a, b) => {
        const sa = Number(a.seasonNumber || 1);
        const sb = Number(b.seasonNumber || 1);
        if (sa !== sb) return sa - sb;
        const ea = Number(a.episodeNumber || 0);
        const eb = Number(b.episodeNumber || 0);
        if (ea !== eb) return ea - eb;
        return (a.title || "").localeCompare(b.title || "");
      });
      const seasons = Array.from(
        new Set(sorted.map((ep) => Number(ep.seasonNumber || 1)))
      ).sort((a, b) => a - b);
      const cover = sorted.find((ep) => getThumbnailUrl(ep)) || sorted[0];
      const latestAddedAt = sorted.reduce((latest, ep) => {
        const ts = ep.addedAt ? new Date(ep.addedAt).getTime() : 0;
        return ts > latest ? ts : latest;
      }, 0);
      const totalSize = sorted.reduce((sum, ep) => sum + Number(ep.size || 0), 0);
      const releaseYear = sorted.find((ep) => ep.releaseYear)?.releaseYear || null;
      const qualityBadge = formatQualityBadge(cover?.videoHeight, cover?.videoWidth);
      return {
        name,
        episodes: sorted,
        seasons,
        coverUrl: cover ? getThumbnailUrl(cover) : "",
        firstEpisode: sorted[0],
        latestAddedAt,
        totalSize,
        releaseYear,
        qualityBadge,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function VideoLibrary({
  videos,
  title,
  subtitle,
  onRemove,
  onEdit,
  onToggleWatchlist,
  isInWatchlist,
  isOwner,
  groupSeries = false,
  showCategoryFilter = false,
  emptyTitle = "No videos found",
  emptyHint = "Your collection is waiting for something to play.",
}) {
  const [sortBy, setSortBy] = useState("newest");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const gradients = [
    "gradient-purple",
    "gradient-blue",
    "gradient-pink",
    "gradient-orange",
    "gradient-green",
  ];

  const filteredByChip = useMemo(() => {
    if (!showCategoryFilter || categoryFilter === "all") return videos;
    return videos.filter((v) => v.category === categoryFilter);
  }, [videos, showCategoryFilter, categoryFilter]);

  const entries = useMemo(() => {
    if (!groupSeries) {
      return sortVideosList(filteredByChip, sortBy).map((video) => ({
        kind: "video",
        id: video.id,
        video,
      }));
    }
    const nonSeries = filteredByChip
      .filter((v) => v.category !== "Series")
      .map((video) => ({
        kind: "video",
        id: video.id,
        title: video.title || "",
        addedAt: video.addedAt,
        size: video.size,
        releaseYear: video.releaseYear,
        video,
      }));
    const seriesShows = buildSeriesShows(filteredByChip.filter((v) => v.category === "Series")).map(
      (show) => ({
        kind: "series",
        id: `series:${show.name}`,
        title: show.name,
        addedAt: show.latestAddedAt,
        size: show.totalSize,
        releaseYear: show.releaseYear,
        show,
      })
    );
    return sortVideosList([...nonSeries, ...seriesShows], sortBy);
  }, [filteredByChip, sortBy, groupSeries]);

  const seriesCount = groupSeries ? entries.filter((e) => e.kind === "series").length : 0;
  const computedSubtitle = subtitle || (
    groupSeries && seriesCount > 0
      ? `${entries.length} title(s) · ${filteredByChip.length} total video(s)`
      : `${filteredByChip.length} video(s) in this view`
  );

  return (
    <section className="library">
      <div className="section-heading">
        <div>
          <h2>{title}</h2>
          <p>{computedSubtitle}</p>
        </div>

        {(entries.length > 1 || showCategoryFilter) && (
          <div className="library-controls">
            {showCategoryFilter && (
              <div className="filter-pills" role="tablist" aria-label="Filter collection">
                {[
                  { id: "all", label: "All" },
                  { id: "Movies", label: "Movies" },
                  { id: "Series", label: "Series" },
                ].map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    role="tab"
                    aria-selected={categoryFilter === chip.id}
                    className={`filter-pill ${categoryFilter === chip.id ? "active" : ""}`}
                    onClick={() => setCategoryFilter(chip.id)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}

            {entries.length > 1 && (
              <select
                className="library-sort-select"
                aria-label="Sort videos"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
              >
                <option value="newest">Newest First</option>
                <option value="title_asc">Title A–Z</option>
                <option value="title_desc">Title Z–A</option>
                <option value="size_desc">Largest Size</option>
                <option value="year_desc">Release Year</option>
              </select>
            )}
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon-wrap">
            <UiIcon name="film" size={28} />
          </div>
          <h3>{emptyTitle}</h3>
          <p>{emptyHint}</p>
        </div>
      ) : (
        <div className="video-grid">
          {entries.map((entry, index) => {
            if (entry.kind === "series") {
              const { show } = entry;
              const metaParts = [
                `${show.seasons.length} Season${show.seasons.length === 1 ? "" : "s"}`,
                `${show.episodes.length} Ep${show.episodes.length === 1 ? "" : "s"}`,
              ];
              if (show.totalSize > 0) metaParts.push(formatCloudBytes(show.totalSize));
              return (
                <Link
                  key={entry.id}
                  to={`/series?show=${encodeURIComponent(show.name)}`}
                  className="video-card series-show-card"
                >
                  <div className={`video-thumbnail ${gradients[index % gradients.length]}`}>
                    <SmartThumbnail src={show.coverUrl} alt={show.name} />
                    <div className="thumbnail-vignette" aria-hidden="true" />
                    <span className="play-icon" aria-hidden="true">
                      <UiIcon name="tv" size={18} />
                    </span>
                    <span className="thumbnail-category">Series</span>
                    {show.qualityBadge && (
                      <div className="thumbnail-badges-right">
                        <span className="thumb-badge quality">{show.qualityBadge}</span>
                      </div>
                    )}
                  </div>
                  <div className="video-info">
                    <h3 title={show.name}>{show.name}</h3>
                    <p className="video-meta-line">{metaParts.join(" · ")}</p>
                  </div>
                </Link>
              );
            }

            const { video } = entry;
            return (
              <VideoCard
                key={video.id}
                video={video}
                index={index}
                onRemove={onRemove}
                onEdit={onEdit}
                onToggleWatchlist={onToggleWatchlist}
                inWatchlist={isInWatchlist(video)}
                isOwner={isOwner}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

function SeriesLibrary({
  videos,
  onRemove,
  onEdit,
  onToggleWatchlist,
  isInWatchlist,
  isOwner,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedSeason, setSelectedSeason] = useState("all");
  const selectedShow = searchParams.get("show") || "";

  const shows = useMemo(() => buildSeriesShows(videos), [videos]);

  const activeShow = shows.find(
    (s) => s.name.toLowerCase() === selectedShow.trim().toLowerCase()
  ) || null;

  const openShow = (showName) => {
    setSelectedSeason("all");
    setSearchParams({ show: showName });
  };

  const closeShow = () => {
    setSelectedSeason("all");
    setSearchParams({});
  };

  if (activeShow) {
    const filteredEpisodes =
      selectedSeason === "all"
        ? activeShow.episodes
        : activeShow.episodes.filter(
            (ep) => String(ep.seasonNumber || 1) === String(selectedSeason)
          );

    return (
      <section className="library">
        <div className="section-heading">
          <div>
            <button
              type="button"
              className="storage-action-btn series-back-btn"
              onClick={closeShow}
            >
              ← All Series
            </button>
            <h2>{activeShow.name}</h2>
            <p>
              {activeShow.seasons.length} season(s) · {activeShow.episodes.length} episode(s)
            </p>
          </div>

          {activeShow.firstEpisode && (
            <Link
              to={`/watch/${activeShow.firstEpisode.id}`}
              className="primary-button"
            >
              <UiIcon name="play" size={14} />
              <span>Play S{activeShow.firstEpisode.seasonNumber || 1} E{activeShow.firstEpisode.episodeNumber || 1}</span>
            </Link>
          )}
        </div>

        {activeShow.seasons.length > 1 && (
          <div className="season-tabs">
            <button
              type="button"
              className={`season-tab ${selectedSeason === "all" ? "active" : ""}`}
              onClick={() => setSelectedSeason("all")}
            >
              All Seasons
            </button>
            {activeShow.seasons.map((s) => (
              <button
                key={s}
                type="button"
                className={`season-tab ${String(selectedSeason) === String(s) ? "active" : ""}`}
                onClick={() => setSelectedSeason(String(s))}
              >
                Season {s}
              </button>
            ))}
          </div>
        )}

        <div className="video-grid">
          {filteredEpisodes.map((ep, index) => (
            <VideoCard
              key={ep.id}
              video={ep}
              index={index}
              onRemove={onRemove}
              onEdit={onEdit}
              onToggleWatchlist={onToggleWatchlist}
              inWatchlist={isInWatchlist(ep)}
              isOwner={isOwner}
            />
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="library">
      <div className="section-heading">
        <div>
          <h2>Series</h2>
          <p>{shows.length} show(s) · {videos.length} episode(s)</p>
        </div>
      </div>

      {shows.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon-wrap">
            <UiIcon name="tv" size={28} />
          </div>
          <h3>No series found</h3>
          <p>Upload episodes with names like Show.Name.S01E01.mp4 or mark Category as Series.</p>
        </div>
      ) : (
        <div className="video-grid">
          {shows.map((show, index) => (
            <div
              key={show.name}
              className="video-card series-show-card"
              onClick={() => openShow(show.name)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openShow(show.name);
                }
              }}
            >
              <div className={`video-thumbnail gradient-${["purple", "blue", "pink", "orange", "green"][index % 5]}`}>
                <SmartThumbnail src={show.coverUrl} alt={show.name} />
                <div className="thumbnail-vignette" aria-hidden="true" />
                <span className="play-icon" aria-hidden="true">
                  <UiIcon name="tv" size={18} />
                </span>
                <span className="thumbnail-category">{show.episodes.length} Ep{show.episodes.length === 1 ? "" : "s"}</span>
                {show.qualityBadge && (
                  <div className="thumbnail-badges-right">
                    <span className="thumb-badge quality">{show.qualityBadge}</span>
                  </div>
                )}
              </div>
              <div className="video-info">
                <h3 title={show.name}>{show.name}</h3>
                <p className="video-meta-line">{show.seasons.length} Season(s) · Click to browse</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Home({
  videos,
  onRemove,
  onEdit,
  onToggleWatchlist,
  isInWatchlist,
  onDismissProgress,
  isOwner,
}) {
  const continueWatching = useMemo(() => {
    return videos
      .filter((v) => {
        const saved = getSavedProgressSeconds(v);
        const dur = Number(v.durationSeconds || 0);
        if (saved <= 5) return false;
        if (dur > 20 && dur - saved < 12) return false;
        return true;
      })
      .sort((a, b) => {
        const ta = a.lastWatchedAt ? new Date(a.lastWatchedAt).getTime() : 0;
        const tb = b.lastWatchedAt ? new Date(b.lastWatchedAt).getTime() : 0;
        return tb - ta;
      })
      .slice(0, 8);
  }, [videos]);

  const featured = useMemo(() => {
    if (continueWatching.length > 0) return continueWatching[0];
    return videos.find((v) => getThumbnailUrl(v)) || videos[0] || null;
  }, [continueWatching, videos]);

  const featuredThumb = featured ? getThumbnailUrl(featured) : "";
  const featuredQuality = featured ? formatQualityBadge(featured.videoHeight, featured.videoWidth) : "";
  const featuredDuration = featured ? formatDurationShort(featured.durationSeconds) : "";
  const featuredSaved = featured ? getSavedProgressSeconds(featured) : 0;
  const featuredInWatchlist = featured ? isInWatchlist(featured) : false;

  const totalSeriesShows = useMemo(
    () => buildSeriesShows(videos.filter((v) => v.category === "Series")).length,
    [videos]
  );

  return (
    <>
      <section className={`hero ${featuredThumb ? "hero-with-media" : ""}`}>
        {featuredThumb && (
          <img
            src={featuredThumb}
            alt=""
            aria-hidden="true"
            className="hero-backdrop-image"
          />
        )}
        <div className="hero-scrim" aria-hidden="true" />

        <div className="hero-content">
          <span className="eyebrow">
            {featuredSaved > 5 ? "PICK UP WHERE YOU LEFT OFF" : featured ? "FEATURED IN YOUR VAULT" : "YOUR PERSONAL STREAMING SPACE"}
          </span>

          <h2>
            {featured ? (
              featured.title
            ) : (
              <>
                Your entertainment.
                <br />
                Your universe.
              </>
            )}
          </h2>

          {featured && (
            <div className="hero-meta-pills">
              {featured.releaseYear && <span className="hero-pill">{featured.releaseYear}</span>}
              {featured.category && <span className="hero-pill">{featured.category}</span>}
              {featuredQuality && <span className="hero-pill accent">{featuredQuality}</span>}
              {featuredDuration && <span className="hero-pill">{featuredDuration}</span>}
            </div>
          )}

          <p className="hero-synopsis">
            {featured?.description
              ? featured.description
              : "One private cinema for every movie, every series episode, and every story across your laptop and cloud."}
          </p>

          {featured && (
            <div className="hero-actions">
              <Link to={`/watch/${featured.id}`} className="primary-button">
                <UiIcon name="play" size={14} />
                <span>{featuredSaved > 5 ? "Resume Watching" : "Watch Now"}</span>
              </Link>
              <button
                type="button"
                className={`secondary-glass-button ${featuredInWatchlist ? "active" : ""}`}
                onClick={() => onToggleWatchlist(featured)}
              >
                <UiIcon name={featuredInWatchlist ? "check" : "plus"} size={15} />
                <span>{featuredInWatchlist ? "In My List" : "My List"}</span>
              </button>
            </div>
          )}
        </div>

        {featuredThumb ? (
          <Link to={`/watch/${featured.id}`} className="hero-showcase-card" aria-label={`Watch ${featured.title}`}>
            <SmartThumbnail src={featuredThumb} alt={featured.title} />
            <div className="thumbnail-vignette" aria-hidden="true" />
            <span className="hero-showcase-play" aria-hidden="true">
              <UiIcon name="play" size={22} />
            </span>
          </Link>
        ) : (
          <div className="hero-decoration" aria-hidden="true">
            <div className="hero-orbit orbit-one" />
            <div className="hero-orbit orbit-two" />
            <div className="hero-symbol">
              <UiIcon name="play" size={28} />
            </div>
          </div>
        )}
      </section>

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-icon">
            <UiIcon name="library" size={20} />
          </span>
          <div>
            <h3>{videos.length}</h3>
            <p>Total Videos</p>
          </div>
        </div>

        <div className="stat-card">
          <span className="stat-icon">
            <UiIcon name="film" size={20} />
          </span>
          <div>
            <h3>{videos.filter((v) => v.category === "Movies").length}</h3>
            <p>Movies</p>
          </div>
        </div>

        <div className="stat-card">
          <span className="stat-icon">
            <UiIcon name="tv" size={20} />
          </span>
          <div>
            <h3>{totalSeriesShows}</h3>
            <p>TV Shows ({videos.filter((v) => v.category === "Series").length} Ep{videos.filter((v) => v.category === "Series").length === 1 ? "" : "s"})</p>
          </div>
        </div>
      </div>

      {continueWatching.length > 0 && (
        <section className="library continue-section">
          <div className="section-heading">
            <div>
              <h2>Continue Watching</h2>
              <p>Pick up right where you left off</p>
            </div>
          </div>

          <div className="video-grid">
            {continueWatching.map((video, index) => (
              <VideoCard
                key={`cw-${video.id}`}
                video={video}
                index={index}
                onRemove={onRemove}
                onEdit={onEdit}
                onToggleWatchlist={onToggleWatchlist}
                inWatchlist={isInWatchlist(video)}
                onDismissProgress={onDismissProgress}
                showResumeMeta
                isOwner={isOwner}
              />
            ))}
          </div>
        </section>
      )}

      <VideoLibrary
        videos={videos}
        title="Your Collection"
        groupSeries
        showCategoryFilter
        onRemove={onRemove}
        onEdit={onEdit}
        onToggleWatchlist={onToggleWatchlist}
        isInWatchlist={isInWatchlist}
        isOwner={isOwner}
      />
    </>
  );
}

function EditVideoModal({ video, onClose, onSaved, onAuthError }) {
  const [title, setTitle] = useState(video.title || "");
  const [category, setCategory] = useState(video.category || "Movies");
  const [releaseYear, setReleaseYear] = useState(video.releaseYear ? String(video.releaseYear) : "");
  const [seriesTitle, setSeriesTitle] = useState(video.seriesTitle || "");
  const [seasonNumber, setSeasonNumber] = useState(video.seasonNumber ? String(video.seasonNumber) : "");
  const [episodeNumber, setEpisodeNumber] = useState(video.episodeNumber ? String(video.episodeNumber) : "");
  const [description, setDescription] = useState(video.description || "");
  const [posterUrl, setPosterUrl] = useState(video.posterUrl || "");
  const [thumbnailFile, setThumbnailFile] = useState(null);
  const [subtitles, setSubtitles] = useState(() =>
    Array.isArray(video.subtitles) ? video.subtitles : []
  );
  const [newSubtitleFiles, setNewSubtitleFiles] = useState([]);
  const [deletingSubId, setDeletingSubId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    getVideoSubtitles(video.id)
      .then((list) => {
        if (active && Array.isArray(list)) {
          setSubtitles(list);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [video.id]);

  const [lookupQuery, setLookupQuery] = useState(() => {
    const parsed = cleanMediaFilename(video.title || video.originalFilename || "");
    return parsed.seriesTitle || parsed.title || video.title || "";
  });
  const [searching, setSearching] = useState(false);
  const [lookupResults, setLookupResults] = useState([]);

  const handleLookup = async (e) => {
    if (e) e.preventDefault();
    const q = lookupQuery.trim();
    if (q.length < 2) return;
    setSearching(true);
    setError("");
    try {
      const results = await searchOnlineMetadata(
        q,
        category === "Series" ? "series" : category === "Movies" ? "movie" : "all"
      );
      setLookupResults(Array.isArray(results) ? results : []);
      if (!results || results.length === 0) {
        setError("No online matches found. Try a shorter movie or show title.");
      }
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key rejected. Please unlock again.");
        return;
      }
      setError("Could not search movie metadata right now.");
    } finally {
      setSearching(false);
    }
  };

  const applyLookupResult = (item) => {
    if (item.category === "Series") {
      setCategory("Series");
      setSeriesTitle(item.title || seriesTitle);
      if (seasonNumber || episodeNumber) {
        const s = seasonNumber ? `S${String(seasonNumber).padStart(2, "0")}` : "";
        const ep = episodeNumber ? `E${String(episodeNumber).padStart(2, "0")}` : "";
        setTitle(`${item.title} ${s}${ep}`.trim());
      } else {
        setTitle(item.title || title);
      }
    } else {
      setCategory(item.category || "Movies");
      setTitle(item.title || title);
    }
    if (item.releaseYear) setReleaseYear(String(item.releaseYear));
    if (item.description) setDescription(item.description);
    if (item.posterUrl) {
      setPosterUrl(item.posterUrl);
      setThumbnailFile(null);
    }
    setLookupResults([]);
  };

  const handleDeleteExistingSubtitle = async (subId) => {
    setDeletingSubId(subId);
    setError("");
    try {
      await deleteVideoSubtitle(video.id, subId);
      const nextSubs = subtitles.filter((s) => s.id !== subId);
      setSubtitles(nextSubs);
      onSaved({ ...video, subtitles: nextSubs, subtitleCount: nextSubs.length });
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key rejected. Please unlock again.");
        return;
      }
      setError(err.response?.data?.message || "Could not remove subtitle.");
    } finally {
      setDeletingSubId("");
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Title cannot be empty.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const updated = await updateCloudVideoMetadata(video.id, {
        title: title.trim(),
        description,
        category,
        seriesTitle: category === "Series" ? seriesTitle.trim() : "",
        seasonNumber: category === "Series" && seasonNumber ? Number(seasonNumber) : null,
        episodeNumber: category === "Series" && episodeNumber ? Number(episodeNumber) : null,
        releaseYear: releaseYear ? Number(releaseYear) : null,
        posterUrl: thumbnailFile ? "" : posterUrl.trim(),
        thumbnailFile,
      });

      const uploadedSubs = [];
      for (const subFile of newSubtitleFiles) {
        const created = await uploadVideoSubtitle(video.id, subFile);
        uploadedSubs.push(created);
      }
      const mergedSubs = [...subtitles, ...uploadedSubs];
      onSaved({
        ...updated,
        subtitles: mergedSubs,
        subtitleCount: mergedSubs.length,
      });
      onClose();
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key rejected. Please unlock again.");
        return;
      }
      setError(err.response?.data?.message || err.message || "Failed to update video details.");
    } finally {
      setSaving(false);
    }
  };

  const [localPreview, setLocalPreview] = useState({ file: null, url: "" });
  useEffect(() => {
    if (!thumbnailFile) return undefined;
    const url = URL.createObjectURL(thumbnailFile);
    const frameId = requestAnimationFrame(() => {
      setLocalPreview({ file: thumbnailFile, url });
    });
    return () => {
      cancelAnimationFrame(frameId);
      URL.revokeObjectURL(url);
    };
  }, [thumbnailFile]);

  const localPreviewUrl =
    thumbnailFile && localPreview.file === thumbnailFile ? localPreview.url : "";
  const previewImage = localPreviewUrl || posterUrl || getThumbnailUrl(video);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Edit video details">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Edit Details &amp; Poster</h3>
          <button type="button" className="storage-action-btn" onClick={onClose} disabled={saving}>
            Close
          </button>
        </div>

        <div className="lookup-box">
          <div className="lookup-row">
            <input
              type="text"
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              placeholder="Search movie/show to auto-fill poster & info..."
            />
            <button
              type="button"
              className="storage-action-btn"
              onClick={handleLookup}
              disabled={searching || lookupQuery.trim().length < 2}
            >
              {searching ? "Searching..." : "Auto-Fill"}
            </button>
          </div>

          {lookupResults.length > 0 && (
            <div className="lookup-results">
              {lookupResults.map((item, idx) => (
                <button
                  type="button"
                  key={`${item.title}-${idx}`}
                  className="lookup-result-item"
                  onClick={() => applyLookupResult(item)}
                >
                  {item.posterUrl && <img src={item.posterUrl} alt="" />}
                  <div>
                    <strong>{item.title} {item.releaseYear ? `(${item.releaseYear})` : ""}</strong>
                    <span>{item.category} · {item.source}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="cloud-upload-form">
          <div className="edit-modal-grid">
            <div>
              <label className="upload-label" htmlFor="edit-title">Title</label>
              <input id="edit-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} required />
            </div>
            <div>
              <label className="upload-label" htmlFor="edit-year">Release Year</label>
              <input id="edit-year" type="number" min="1900" max="2100" value={releaseYear} onChange={(e) => setReleaseYear(e.target.value)} placeholder="2021" />
            </div>
          </div>

          <label className="upload-label" htmlFor="edit-category">Category</label>
          <select id="edit-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="Movies">Movies</option>
            <option value="Series">Series</option>
            <option value="Uncategorized">Uncategorized</option>
          </select>

          {category === "Series" && (
            <div className="edit-series-grid">
              <div>
                <label className="upload-label" htmlFor="edit-series-name">Show Name</label>
                <input id="edit-series-name" type="text" value={seriesTitle} onChange={(e) => setSeriesTitle(e.target.value)} placeholder="e.g. Breaking Bad" />
              </div>
              <div>
                <label className="upload-label" htmlFor="edit-season">Season</label>
                <input id="edit-season" type="number" min="1" value={seasonNumber} onChange={(e) => setSeasonNumber(e.target.value)} placeholder="1" />
              </div>
              <div>
                <label className="upload-label" htmlFor="edit-episode">Episode</label>
                <input id="edit-episode" type="number" min="1" value={episodeNumber} onChange={(e) => setEpisodeNumber(e.target.value)} placeholder="1" />
              </div>
            </div>
          )}

          <label className="upload-label" htmlFor="edit-description">Description</label>
          <textarea id="edit-description" rows="3" value={description} onChange={(e) => setDescription(e.target.value)} />

          <div className="edit-poster-row">
            {previewImage && <img src={previewImage} alt="Poster preview" className="edit-poster-preview" />}
            <div className="edit-poster-inputs">
              <label className="upload-label" htmlFor="edit-poster-file">Custom Poster Image (optional)</label>
              <input
                id="edit-poster-file"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => setThumbnailFile(e.target.files?.[0] || null)}
              />
            </div>
          </div>

          <div className="edit-subtitles-box">
            <label className="upload-label" htmlFor="edit-subtitle-files">Subtitles (.srt / .vtt)</label>
            {subtitles.length > 0 && (
              <div className="edit-subtitle-list">
                {subtitles.map((sub) => (
                  <div className="edit-subtitle-row" key={sub.id}>
                    <span>{sub.label || "Subtitles"}</span>
                    <button
                      type="button"
                      className="storage-action-btn"
                      disabled={saving || deletingSubId === sub.id}
                      onClick={() => handleDeleteExistingSubtitle(sub.id)}
                    >
                      {deletingSubId === sub.id ? "Removing..." : "Remove"}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <input
              id="edit-subtitle-files"
              type="file"
              accept=".vtt,.srt,text/vtt,application/x-subrip"
              multiple
              disabled={saving}
              onChange={(e) => setNewSubtitleFiles(Array.from(e.target.files || []))}
            />
            {newSubtitleFiles.length > 0 && (
              <p className="manager-hint">
                Ready to upload: {newSubtitleFiles.map((f) => f.name).join(", ")}
              </p>
            )}
          </div>

          {error && <div className="manager-error">{error}</div>}

          <div className="modal-footer">
            <button type="button" className="storage-action-btn" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={saving}>
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function OwnerAccess({ onUnlock, authError }) {
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setError("Enter your MediaVault owner key.");
      return;
    }

    setChecking(true);
    setError("");
    try {
      await verifyOwnerKey(trimmed);
      onUnlock(trimmed);
    } catch (err) {
      if (err.response?.status === 401) {
        setError("Invalid owner key. Check MEDIAVAULT_ADMIN_KEY on your backend and try again.");
      } else {
        setError(err.response?.data?.message || err.message || "Could not verify owner key. Try again.");
      }
    } finally {
      setChecking(false);
    }
  };

  const displayError = error || authError;

  return (
    <section className="library-manager">
      <div className="manager-panel">
        <h2>Owner access required</h2>
        <p className="manager-hint">Library management is restricted to the owner. Visitors can browse and watch videos without unlocking.</p>

        <form onSubmit={handleSubmit} className="owner-form">
          <label className="upload-label" htmlFor="owner-key-input">Owner Key</label>
          <div className="owner-input-row">
            <input
              id="owner-key-input"
              type={showKey ? "text" : "password"}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Paste your MediaVault owner key"
              autoComplete="current-password"
              disabled={checking}
            />
            <button
              type="button"
              className="owner-toggle-button"
              onClick={() => setShowKey((prev) => !prev)}
              disabled={checking}
            >
              {showKey ? "Hide" : "Show"}
            </button>
          </div>
          <div>
            <button className="primary-button" type="submit" disabled={checking || !keyInput.trim()}>
              {checking ? "Verifying..." : "Unlock Management"}
            </button>
          </div>
        </form>

        {displayError && <div className="manager-error" role="alert">{displayError}</div>}
      </div>
    </section>
  );
}

function ManageLibrary({ onScanComplete, onAuthError, onLockOwner }) {
  const cloudBase = (import.meta.env.VITE_CLOUD_API_URL || "").replace(/\/$/, "");
  const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  const cloudMode = Boolean(cloudBase);
  const localMode = Boolean(apiBase) && apiBase !== cloudBase;
  const fileInput = useRef(null);
  const subFileInput = useRef(null);
  const [folders, setFolders] = useState([]);
  const [folderPath, setFolderPath] = useState("");
  const [loading, setLoading] = useState(localMode);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [uploadFiles, setUploadFiles] = useState([]);
  const [subtitleFiles, setSubtitleFiles] = useState([]);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadCategory, setUploadCategory] = useState("Movies");
  const [uploadSeriesTitle, setUploadSeriesTitle] = useState("");
  const [uploadSeason, setUploadSeason] = useState("");
  const [uploadEpisode, setUploadEpisode] = useState("");
  const [uploadYear, setUploadYear] = useState("");
  const [uploadPosterUrl, setUploadPosterUrl] = useState("");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [autoFilling, setAutoFilling] = useState(false);

  const [storageInfo, setStorageInfo] = useState(null);
  const [storageLoading, setStorageLoading] = useState(cloudMode);
  const [storageError, setStorageError] = useState("");
  const [editingQuota, setEditingQuota] = useState(false);
  const [quotaInputGb, setQuotaInputGb] = useState("9.31");
  const [savingQuota, setSavingQuota] = useState(false);

  const [localStorageInfo, setLocalStorageInfo] = useState(null);
  const [localStorageLoading, setLocalStorageLoading] = useState(localMode);
  const [localStorageError, setLocalStorageError] = useState("");
  const [editingLocalQuota, setEditingLocalQuota] = useState(false);
  const [localQuotaInputGb, setLocalQuotaInputGb] = useState("");
  const [savingLocalQuota, setSavingLocalQuota] = useState(false);

  const loadCloudStorage = async () => {
    if (!cloudMode) return;
    setStorageLoading(true);
    setStorageError("");
    try {
      const info = await getCloudStorageInfo();
      setStorageInfo(info);
      setQuotaInputGb(String(Number((info.quotaBytes / 1_073_741_824).toFixed(2))));
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Invalid owner key. Please unlock management again.");
        return;
      }
      setStorageError(err.response?.data?.message || "Could not load cloud storage usage.");
    } finally {
      setStorageLoading(false);
    }
  };

  const loadLocalStorage = async () => {
    if (!localMode) return;
    setLocalStorageLoading(true);
    setLocalStorageError("");
    try {
      const info = await getLocalStorageInfo();
      setLocalStorageInfo(info);
      setLocalQuotaInputGb(info.customLimitActive
        ? String(Number((info.quotaBytes / 1_073_741_824).toFixed(2)))
        : "");
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Invalid owner key. Please unlock management again.");
        return;
      }
      setLocalStorageError(err.response?.data?.message || "Laptop server is offline or unreachable.");
    } finally {
      setLocalStorageLoading(false);
    }
  };

  const loadFolders = async () => {
    try {
      const data = await getAllFolders();
      setFolders(data);
      setError("");
    } catch (err) {
      setError(
        err.response?.status === 401
          ? "Invalid owner key. Please unlock management again."
          : "Laptop server is offline or unreachable. Open your laptop to scan local folders."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    if (cloudMode) {
      getCloudStorageInfo()
        .then((info) => {
          if (!active) return;
          setStorageInfo(info);
          setQuotaInputGb(String(Number((info.quotaBytes / 1_073_741_824).toFixed(2))));
          setStorageError("");
        })
        .catch((err) => {
          if (!active) return;
          if (err.response?.status === 401) {
            onAuthError("Invalid owner key. Please unlock management again.");
            return;
          }
          setStorageError(err.response?.data?.message || "Could not load cloud storage usage.");
        })
        .finally(() => {
          if (active) setStorageLoading(false);
        });
    }
    if (localMode) {
      getAllFolders()
        .then((data) => { if (active) setFolders(data); })
        .catch((err) => {
          if (active) {
            setError(err.response?.status === 401
              ? "Invalid owner key. Please unlock management again."
              : "Laptop server is offline right now. Open your laptop to scan local folders.");
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      getLocalStorageInfo()
        .then((info) => {
          if (!active) return;
          setLocalStorageInfo(info);
          setLocalQuotaInputGb(info.customLimitActive
            ? String(Number((info.quotaBytes / 1_073_741_824).toFixed(2)))
            : "");
          setLocalStorageError("");
        })
        .catch((err) => {
          if (!active) return;
          if (err.response?.status === 401) {
            onAuthError("Invalid owner key. Please unlock management again.");
            return;
          }
          setLocalStorageError(err.response?.data?.message || "Laptop server is offline right now.");
        })
        .finally(() => {
          if (active) setLocalStorageLoading(false);
        });
    }
    return () => { active = false; };
  }, [cloudMode, localMode, onAuthError]);

  const handleSaveLocalQuota = async (e) => {
    e.preventDefault();
    const raw = localQuotaInputGb.trim();
    const parsed = raw === "" ? 0 : Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000) {
      setLocalStorageError("Enter a limit in GB (or leave blank / 0 for full drive capacity).");
      return;
    }
    setSavingLocalQuota(true);
    setLocalStorageError("");
    try {
      const updated = await updateLocalStorageQuota(parsed);
      setLocalStorageInfo(updated);
      setLocalQuotaInputGb(updated.customLimitActive
        ? String(Number((updated.quotaBytes / 1_073_741_824).toFixed(2)))
        : "");
      setEditingLocalQuota(false);
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key was rejected (401). Please unlock again.");
        return;
      }
      setLocalStorageError(err.response?.data?.message || "Could not update laptop storage limit.");
    } finally {
      setSavingLocalQuota(false);
    }
  };

  const handleSaveQuota = async (e) => {
    e.preventDefault();
    const parsed = Number(quotaInputGb);
    const hardMaxGb = storageInfo?.hardMaxBytes
      ? Number((storageInfo.hardMaxBytes / 1_073_741_824).toFixed(2))
      : 9.17;
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > hardMaxGb) {
      setStorageError(`Free-tier lock: enter a limit between 0.1 and ${hardMaxGb} GB (keeps total under 10 GB so $0.00 is charged).`);
      return;
    }
    setSavingQuota(true);
    setStorageError("");
    try {
      const updated = await updateCloudStorageQuota(parsed);
      setStorageInfo(updated);
      setQuotaInputGb(String(Number((updated.quotaBytes / 1_073_741_824).toFixed(2))));
      setEditingQuota(false);
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key was rejected (401). Please unlock again.");
        return;
      }
      setStorageError(err.response?.data?.message || "Could not update storage limit.");
    } finally {
      setSavingQuota(false);
    }
  };

  const handleFilesSelected = (filesList) => {
    const files = Array.from(filesList || []);
    setUploadFiles(files);
    setUploadPosterUrl("");
    if (files.length === 1) {
      const parsed = cleanMediaFilename(files[0].name);
      setUploadTitle(parsed.title);
      setUploadCategory(parsed.category);
      setUploadSeriesTitle(parsed.seriesTitle || "");
      setUploadSeason(parsed.seasonNumber ? String(parsed.seasonNumber) : "");
      setUploadEpisode(parsed.episodeNumber ? String(parsed.episodeNumber) : "");
      setUploadYear(parsed.releaseYear ? String(parsed.releaseYear) : "");
    } else if (files.length > 1) {
      const parsedFirst = cleanMediaFilename(files[0].name);
      setUploadTitle("");
      setUploadCategory(parsedFirst.category);
      setUploadSeriesTitle(parsedFirst.seriesTitle || "");
      setUploadSeason("");
      setUploadEpisode("");
      setUploadYear("");
    }
  };

  const handleAutoFillUpload = async () => {
    const q = (uploadSeriesTitle || uploadTitle).trim();
    if (q.length < 2) return;
    setAutoFilling(true);
    setError("");
    try {
      const results = await searchOnlineMetadata(
        q,
        uploadCategory === "Series" ? "series" : uploadCategory === "Movies" ? "movie" : "all"
      );
      if (results && results.length > 0) {
        const best = results[0];
        if (best.category === "Series") {
          setUploadCategory("Series");
          setUploadSeriesTitle(best.title || uploadSeriesTitle);
        } else {
          setUploadTitle(best.title || uploadTitle);
        }
        if (best.releaseYear) setUploadYear(String(best.releaseYear));
        if (best.description && !uploadDescription.trim()) setUploadDescription(best.description);
        if (best.posterUrl) setUploadPosterUrl(best.posterUrl);
        setMessage(`Matched "${best.title}" (${best.source}).`);
      } else {
        setError("No online poster/info match found for that title.");
      }
    } catch {
      setError("Could not look up movie info right now.");
    } finally {
      setAutoFilling(false);
    }
  };

  const handleAddFolder = async (e) => {
    e.preventDefault();
    if (!folderPath.trim()) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await registerFolder(folderPath.trim());
      setFolderPath("");
      setMessage("Folder registered successfully.");
      await loadFolders();
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key was rejected (401). Please enter your current owner key.");
        return;
      }
      setError(
        err.response?.data?.detail ||
        "Could not register folder. Check that the folder exists inside MediaVaultLibrary."
      );
    } finally {
      setBusy(false);
    }
  };

  const captureVideoThumbnail = (file) => new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const finish = (blob) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
      resolve(blob);
    };
    const timeout = setTimeout(() => finish(null), 3500);
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const target = Number.isFinite(video.duration) && video.duration > 1.5
        ? Math.min(2, video.duration * 0.1)
        : 0;
      video.currentTime = target;
    };
    video.onseeked = () => {
      try {
        if (!video.videoWidth || !video.videoHeight) return finish(null);
        const width = Math.min(480, video.videoWidth);
        const height = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * width));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d")?.drawImage(video, 0, 0, width, height);
        canvas.toBlob((blob) => finish(blob), "image/jpeg", 0.8);
      } catch {
        finish(null);
      }
    };
    video.onerror = () => finish(null);
    video.src = objectUrl;
  });

  const handleCloudUpload = async (e) => {
    e.preventDefault();
    if (!uploadFiles.length) {
      setError("Choose at least one video file to upload.");
      return;
    }
    if (exceedsRemaining) {
      setError(
        `Upload blocked to keep your account at $0.00: selected files (${formatCloudBytes(selectedTotalBytes)}) exceed your remaining ${formatCloudBytes(storageInfo.remainingBytes)} free-tier space.`
      );
      return;
    }

    setUploading(true);
    setBusy(true);
    setError("");
    setMessage("Uploading videos to cloud storage...");
    setUploadProgress(0);

    let completed = 0;
    try {
      for (let index = 0; index < uploadFiles.length; index++) {
        const file = uploadFiles[index];
        const parsed = cleanMediaFilename(file.name);
        const baseProgress = (index / uploadFiles.length) * 100;
        const thumbnailBlob = uploadPosterUrl ? null : await captureVideoThumbnail(file);
        await uploadCloudVideo(
          file,
          {
            title: uploadFiles.length === 1 && uploadTitle.trim() ? uploadTitle.trim() : parsed.title,
            description: uploadDescription,
            category: uploadFiles.length === 1 ? uploadCategory : parsed.category,
            seriesTitle: uploadFiles.length === 1 && uploadSeriesTitle.trim() ? uploadSeriesTitle.trim() : parsed.seriesTitle,
            seasonNumber: uploadFiles.length === 1 && uploadSeason ? Number(uploadSeason) : parsed.seasonNumber,
            episodeNumber: uploadFiles.length === 1 && uploadEpisode ? Number(uploadEpisode) : parsed.episodeNumber,
            releaseYear: uploadFiles.length === 1 && uploadYear ? Number(uploadYear) : parsed.releaseYear,
            posterUrl: uploadFiles.length === 1 ? uploadPosterUrl : "",
          },
          (percent) => setUploadProgress(Math.round(baseProgress + percent / uploadFiles.length)),
          thumbnailBlob,
          subtitleFiles
        );
        completed++;
      }
      setUploadFiles([]);
      setSubtitleFiles([]);
      if (fileInput.current) fileInput.current.value = "";
      if (subFileInput.current) subFileInput.current.value = "";
      setUploadTitle("");
      setUploadSeriesTitle("");
      setUploadSeason("");
      setUploadEpisode("");
      setUploadYear("");
      setUploadPosterUrl("");
      setUploadDescription("");
      setUploadProgress(100);
      setMessage(`Successfully uploaded ${uploadFiles.length} video(s) to cloud storage.`);
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key was rejected (401). Please enter your current owner key.");
        return;
      }
      setUploadFiles(uploadFiles.slice(completed));
      if (fileInput.current) fileInput.current.value = "";
      const detail = err.response?.data?.message || err.response?.data?.detail || err.message || "Cloud upload failed.";
      setError(`${completed} of ${uploadFiles.length} uploaded. ${detail} Remaining files can be retried.`);
      setMessage("");
    } finally {
      if (completed > 0) {
        try {
          await Promise.all([onScanComplete(), loadCloudStorage()]);
        } catch {
          setError("Some videos uploaded, but the library could not refresh. Reload the page to see them.");
        }
      }
      setUploading(false);
      setBusy(false);
    }
  };

  const handleDeleteFolder = async (folder) => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await deleteFolder(folder.id);
      await Promise.all([loadFolders(), onScanComplete(), loadLocalStorage()]);
      setMessage(`Removed folder "${folder.name}" from registered folders.`);
    } catch (err) {
      if (err.response?.status === 401) {
        onAuthError("Owner key was rejected (401). Please enter your current owner key.");
        return;
      }
      setError(err.response?.data?.message || err.response?.data?.detail || "Could not remove folder.");
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async () => {
    setBusy(true);
    setMessage("Scanning registered folders. Please wait...");
    setError("");
    try {
      const result = await scanVideos();
      await Promise.all([onScanComplete(), loadLocalStorage(), loadFolders()]);
      setMessage(result || "Library scan completed successfully.");
    } catch (err) {
      setError(err.response?.data?.detail || "Library scanning failed. Check the backend.");
      setMessage("");
    } finally {
      setBusy(false);
    }
  };

  const selectedTotalBytes = uploadFiles.reduce((sum, f) => sum + f.size, 0) +
    subtitleFiles.reduce((sum, f) => sum + f.size, 0);
  const exceedsRemaining = Boolean(
    storageInfo && selectedTotalBytes > 0 && selectedTotalBytes > storageInfo.remainingBytes
  );
  const usedPercent = storageInfo ? Math.min(100, Math.max(0, storageInfo.usedPercent || 0)) : 0;
  const barTone = usedPercent >= 95 ? "critical" : usedPercent >= 80 ? "warn" : "ok";
  const localUsedPercent = localStorageInfo ? Math.min(100, Math.max(0, localStorageInfo.usedPercent || 0)) : 0;
  const localBarTone = localUsedPercent >= 95 ? "critical" : localUsedPercent >= 80 ? "warn" : "ok";

  return (
    <section className="library-manager">
      <div className="section-heading">
        <div>
          <h2>Manage Library</h2>
          <p>{cloudMode ? "Upload videos to your cloud collection." : "Register folders inside MediaVaultLibrary and scan your media."}</p>
        </div>
        <div className="section-actions">
          <button type="button" className="remove-video-button" onClick={onLockOwner}>
            Lock Owner Access
          </button>
        </div>
      </div>

      {cloudMode && (
        <div className="manager-panel storage-panel">
          <div className="storage-header">
            <div>
              <h3>Cloud Storage</h3>
              <p className="manager-hint">
                {storageInfo
                  ? `${storageInfo.provider || "Cloud"} bucket: ${storageInfo.bucket} · ${storageInfo.objectCount} file(s)`
                  : "Live storage usage from cloud bucket."}
              </p>
            </div>
            <div className="storage-actions">
              <button
                type="button"
                className="storage-action-btn"
                onClick={loadCloudStorage}
                disabled={storageLoading || savingQuota}
              >
                {storageLoading ? "Refreshing..." : "Refresh"}
              </button>
              <button
                type="button"
                className="storage-action-btn"
                onClick={() => setEditingQuota((prev) => !prev)}
                disabled={storageLoading || savingQuota}
              >
                {editingQuota ? "Cancel" : "Edit Limit"}
              </button>
            </div>
          </div>

          {editingQuota && (
            <form onSubmit={handleSaveQuota} className="storage-quota-form">
              <label htmlFor="storage-quota-gb">
                Total storage limit (max {storageInfo?.hardMaxBytes ? Number((storageInfo.hardMaxBytes / 1_073_741_824).toFixed(2)) : 9.17} GB):
              </label>
              <input
                id="storage-quota-gb"
                type="number"
                step="0.01"
                min="0.1"
                max={storageInfo?.hardMaxBytes ? Number((storageInfo.hardMaxBytes / 1_073_741_824).toFixed(2)) : 9.17}
                value={quotaInputGb}
                onChange={(e) => setQuotaInputGb(e.target.value)}
                disabled={savingQuota}
              />
              <button type="submit" className="primary-button" disabled={savingQuota}>
                {savingQuota ? "Saving..." : "Save Limit"}
              </button>
            </form>
          )}

          {storageError && <div className="manager-error">{storageError}</div>}

          {storageLoading && !storageInfo ? (
            <p className="manager-hint">Checking cloud bucket usage...</p>
          ) : storageInfo ? (
            <>
              <div
                className="storage-bar-track"
                role="progressbar"
                aria-valuenow={Math.round(usedPercent)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Cloud storage usage"
              >
                <div
                  className={`storage-bar-fill tone-${barTone}`}
                  style={{ width: `${Math.max(usedPercent, storageInfo.usedBytes > 0 ? 2 : 0)}%` }}
                />
              </div>

              <div className="storage-stats-grid">
                <div className="storage-stat-box">
                  <span className="storage-stat-label">Total Limit</span>
                  <strong className="storage-stat-value">{formatCloudBytes(storageInfo.quotaBytes)}</strong>
                  <span className="storage-stat-sub">
                    Hard free-tier lock (stays under 10 GB)
                  </span>
                </div>

                <div className="storage-stat-box">
                  <span className="storage-stat-label">Uploaded / Used</span>
                  <strong className="storage-stat-value">{formatCloudBytes(storageInfo.usedBytes)}</strong>
                  <span className="storage-stat-sub">
                    {storageInfo.videoCount} video(s) · {formatCloudBytes(storageInfo.videoBytes)}
                    {storageInfo.assetBytes > 0 ? ` + ${formatCloudBytes(storageInfo.assetBytes)} assets` : ""}
                  </span>
                </div>

                <div className="storage-stat-box">
                  <span className="storage-stat-label">Storage Left</span>
                  <strong className={`storage-stat-value tone-${barTone}`}>
                    {formatCloudBytes(storageInfo.remainingBytes)}
                  </strong>
                  <span className="storage-stat-sub">{usedPercent.toFixed(1)}% used</span>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {localMode && (
        <div className="manager-panel storage-panel">
          <div className="storage-header">
            <div>
              <h3>Laptop Storage</h3>
              <p className="manager-hint">
                {localStorageInfo
                  ? `${localStorageInfo.driveName || "Local Drive"} · ${localStorageInfo.videoCount} video(s) in ${localStorageInfo.rootPath || "MediaVaultLibrary"}`
                  : "Live storage usage from your laptop backend."}
              </p>
            </div>
            <div className="storage-actions">
              <button
                type="button"
                className="storage-action-btn"
                onClick={loadLocalStorage}
                disabled={localStorageLoading || savingLocalQuota}
              >
                {localStorageLoading ? "Refreshing..." : "Refresh"}
              </button>
              <button
                type="button"
                className="storage-action-btn"
                onClick={() => setEditingLocalQuota((prev) => !prev)}
                disabled={localStorageLoading || savingLocalQuota}
              >
                {editingLocalQuota ? "Cancel" : "Edit Limit"}
              </button>
            </div>
          </div>

          {editingLocalQuota && (
            <form onSubmit={handleSaveLocalQuota} className="storage-quota-form">
              <label htmlFor="local-storage-quota-gb">
                MediaVault laptop limit in GB (leave 0 for full drive):
              </label>
              <input
                id="local-storage-quota-gb"
                type="number"
                step="0.5"
                min="0"
                placeholder="0 (full drive)"
                value={localQuotaInputGb}
                onChange={(e) => setLocalQuotaInputGb(e.target.value)}
                disabled={savingLocalQuota}
              />
              <button type="submit" className="primary-button" disabled={savingLocalQuota}>
                {savingLocalQuota ? "Saving..." : "Save Limit"}
              </button>
            </form>
          )}

          {localStorageError && <div className="manager-error">{localStorageError}</div>}

          {localStorageLoading && !localStorageInfo ? (
            <p className="manager-hint">Checking laptop drive storage...</p>
          ) : localStorageInfo ? (
            <>
              <div
                className="storage-bar-track"
                role="progressbar"
                aria-valuenow={Math.round(localUsedPercent)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Laptop storage usage"
              >
                <div
                  className={`storage-bar-fill tone-${localBarTone}`}
                  style={{ width: `${Math.max(localUsedPercent, localStorageInfo.usedBytes > 0 ? 2 : 0)}%` }}
                />
              </div>

              <div className="storage-stats-grid">
                <div className="storage-stat-box">
                  <span className="storage-stat-label">
                    {localStorageInfo.customLimitActive ? "Library Limit" : "Drive Limit"}
                  </span>
                  <strong className="storage-stat-value">{formatCloudBytes(localStorageInfo.quotaBytes)}</strong>
                  <span className="storage-stat-sub">
                    {localStorageInfo.customLimitActive
                      ? `Custom cap · ${formatCloudBytes(localStorageInfo.driveTotalBytes)} drive`
                      : "Full laptop drive capacity"}
                  </span>
                </div>

                <div className="storage-stat-box">
                  <span className="storage-stat-label">
                    {localStorageInfo.customLimitActive ? "MediaVault Used" : "Drive Used"}
                  </span>
                  <strong className="storage-stat-value">{formatCloudBytes(localStorageInfo.usedBytes)}</strong>
                  <span className="storage-stat-sub">
                    {localStorageInfo.videoCount} video(s) · {formatCloudBytes(localStorageInfo.videoBytes)} in MediaVault
                  </span>
                </div>

                <div className="storage-stat-box">
                  <span className="storage-stat-label">Storage Left</span>
                  <strong className={`storage-stat-value tone-${localBarTone}`}>
                    {formatCloudBytes(localStorageInfo.remainingBytes)}
                  </strong>
                  <span className="storage-stat-sub">
                    {localUsedPercent.toFixed(1)}% used
                    {localStorageInfo.customLimitActive && localStorageInfo.driveUsableBytes > 0
                      ? ` · ${formatCloudBytes(localStorageInfo.driveUsableBytes)} free on disk`
                      : ""}
                  </span>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      <div className="manager-panel">
        <h3>Upload videos to cloud</h3>
        <p className="manager-hint">Videos upload directly to cloud storage in chunks. Uploads over your free-tier limit are strictly blocked.</p>
        <form onSubmit={handleCloudUpload} className="cloud-upload-form">
          <label className="upload-label" htmlFor="cloud-video-files">Choose video files</label>
          <input
            ref={fileInput}
            id="cloud-video-files"
            type="file"
            disabled={busy}
            accept="video/*,.mkv,.avi,.mov,.mp4,.webm"
            multiple
            onChange={(e) => handleFilesSelected(e.target.files)}
          />
          {uploadFiles.length > 0 && (
            <p className="manager-hint">
              {uploadFiles.length} file(s) selected · {formatCloudBytes(selectedTotalBytes)} total
            </p>
          )}
          {exceedsRemaining && (
            <div className="storage-warning" role="alert">
              Upload blocked to keep your bill at $0.00: selected files ({formatCloudBytes(selectedTotalBytes)}) exceed your remaining{" "}
              {formatCloudBytes(storageInfo.remainingBytes)} free-tier space. Delete an existing video first to free space.
            </div>
          )}
          {uploadFiles.length === 1 && (
            <div className="upload-meta-card">
              <div className="edit-modal-grid">
                <div>
                  <label className="upload-label" htmlFor="upload-title">Clean Title</label>
                  <input
                    id="upload-title"
                    type="text"
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    disabled={busy}
                    placeholder="Movie or episode title"
                  />
                </div>
                <div>
                  <label className="upload-label" htmlFor="upload-year">Year (optional)</label>
                  <input
                    id="upload-year"
                    type="number"
                    min="1900"
                    max="2100"
                    value={uploadYear}
                    onChange={(e) => setUploadYear(e.target.value)}
                    disabled={busy}
                    placeholder="2021"
                  />
                </div>
              </div>
              <div className="upload-autofill-row">
                <button
                  type="button"
                  className="storage-action-btn"
                  onClick={handleAutoFillUpload}
                  disabled={busy || autoFilling || (uploadSeriesTitle || uploadTitle).trim().length < 2}
                >
                  {autoFilling ? "Looking up..." : "Auto-Fill Poster & Description"}
                </button>
                {uploadPosterUrl && <span className="manager-hint">✓ Poster matched</span>}
              </div>
            </div>
          )}
          {uploadFiles.length > 1 && (
            <ul className="manager-hint" aria-label="Files awaiting upload">
              {uploadFiles.map((file, index) => (
                <li key={`${file.name}-${index}`}>
                  {cleanMediaFilename(file.name).title} ({file.name})
                </li>
              ))}
            </ul>
          )}

          <label className="upload-label" htmlFor="cloud-subtitle-files">Subtitles (optional .srt / .vtt)</label>
          <input
            ref={subFileInput}
            id="cloud-subtitle-files"
            type="file"
            disabled={busy}
            accept=".vtt,.srt,text/vtt,application/x-subrip"
            multiple
            onChange={(e) => setSubtitleFiles(Array.from(e.target.files || []))}
          />
          {subtitleFiles.length > 0 && (
            <p className="manager-hint">
              {subtitleFiles.length} subtitle file(s): {subtitleFiles.map((file) => file.name).join(", ")}
            </p>
          )}

          <label className="upload-label" htmlFor="upload-category">Category</label>
          <select id="upload-category" value={uploadCategory} onChange={(e) => setUploadCategory(e.target.value)}>
            <option value="Movies">Movies</option>
            <option value="Series">Series</option>
            <option value="Uncategorized">Uncategorized</option>
          </select>

          {uploadCategory === "Series" && uploadFiles.length <= 1 && (
            <div className="edit-series-grid">
              <div>
                <label className="upload-label" htmlFor="upload-series-title">Show Name</label>
                <input id="upload-series-title" type="text" value={uploadSeriesTitle} onChange={(e) => setUploadSeriesTitle(e.target.value)} disabled={busy} placeholder="Show name" />
              </div>
              <div>
                <label className="upload-label" htmlFor="upload-season">Season</label>
                <input id="upload-season" type="number" min="1" value={uploadSeason} onChange={(e) => setUploadSeason(e.target.value)} disabled={busy} placeholder="1" />
              </div>
              <div>
                <label className="upload-label" htmlFor="upload-episode">Episode</label>
                <input id="upload-episode" type="number" min="1" value={uploadEpisode} onChange={(e) => setUploadEpisode(e.target.value)} disabled={busy} placeholder="1" />
              </div>
            </div>
          )}

          <label className="upload-label" htmlFor="upload-description">Description (optional)</label>
          <textarea id="upload-description" value={uploadDescription} onChange={(e) => setUploadDescription(e.target.value)} placeholder="Add a description for these videos" rows="3" />
          <button className="primary-button" disabled={busy || uploadFiles.length === 0 || exceedsRemaining}>
            {exceedsRemaining ? "Storage Limit Reached" : uploading ? `Uploading ${uploadProgress}%` : "Upload to Cloud"}
          </button>
          {uploading && <progress className="upload-progress" max="100" value={uploadProgress} />}
        </form>
      </div>

      {localMode && (
        <>
          <div className="manager-panel">
            <h3>Register a media folder</h3>
            <form onSubmit={handleAddFolder} className="folder-form">
              <input
                type="text"
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
                placeholder="Enter media folder path"
              />
              <button className="primary-button" disabled={busy}>Add Folder</button>
            </form>
            <p className="manager-hint">Folders must be inside your configured MediaVaultLibrary directory.</p>
          </div>

          <div className="manager-panel">
            <div className="section-heading">
              <div>
                <h3>Registered Folders</h3>
                <p>{folders.length} folders registered</p>
              </div>
              <button className="primary-button" onClick={handleScan} disabled={busy || folders.length === 0}>
                {busy ? "Please wait..." : "Scan Library"}
              </button>
            </div>
            {loading ? (
              <p>Loading folders...</p>
            ) : folders.length === 0 ? (
              <p>No folders registered yet.</p>
            ) : (
              <div className="folder-list">
                {folders.map((folder) => (
                  <div className="folder-item" key={folder.id}>
                    <div className="folder-icon">
                      <UiIcon name="folder" size={20} />
                    </div>
                    <div className="folder-info">
                      <h4>{folder.name}</h4>
                      <p>{folder.path}</p>
                    </div>
                    <button
                      type="button"
                      className="remove-video-button folder-remove-btn"
                      onClick={() => handleDeleteFolder(folder)}
                      disabled={busy}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {message && <div className="manager-message" role="status">{message}</div>}
      {error && <div className="manager-error">{error}</div>}
    </section>
  );
}

function App() {
  const location = useLocation();
  const searchInputRef = useRef(null);
  const [videos, setVideos] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [slowWake, setSlowWake] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [editingVideo, setEditingVideo] = useState(null);
  const [localWatchlist, setLocalWatchlist] = useState(() => readLocalWatchlistIds());
  const [mobileMenuPath, setMobileMenuPath] = useState(null);
  const mobileMenuOpen = mobileMenuPath === location.pathname;

  const [adminKey, setAdminKey] = useState(
    () => (localStorage.getItem("mediavault_admin_key") || "").trim()
  );
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setMobileMenuPath(null);
      }
      if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const refreshVideos = async () => {
    const data = await getAllVideos();
    setVideos(data);
  };

  const saveOwnerKey = (key) => {
    const trimmed = (key || "").trim();
    if (!trimmed) return;
    localStorage.setItem("mediavault_admin_key", trimmed);
    setAdminKey(trimmed);
    setAuthError("");
  };

  const unlockOwner = async () => {
    const key = window.prompt("Enter your MediaVault owner key:");
    const trimmed = (key || "").trim();
    if (!trimmed) return;
    try {
      await verifyOwnerKey(trimmed);
      saveOwnerKey(trimmed);
    } catch (err) {
      alert(err.response?.status === 401
        ? "Invalid owner key. Please try again."
        : "Could not verify owner key. Please try again.");
    }
  };

  const lockOwner = useCallback((reason = "") => {
    localStorage.removeItem("mediavault_admin_key");
    setAdminKey("");
    setAuthError(typeof reason === "string" ? reason : "");
  }, []);

  const isInWatchlist = (video) => Boolean(video?.watchlist) || localWatchlist.has(video?.id);

  const handleToggleWatchlist = async (video) => {
    const next = !isInWatchlist(video);
    const updatedSet = new Set(localWatchlist);
    if (next) updatedSet.add(video.id);
    else updatedSet.delete(video.id);
    setLocalWatchlist(updatedSet);
    localStorage.setItem("mediavault_watchlist", JSON.stringify(Array.from(updatedSet)));

    setVideos((curr) =>
      curr.map((v) => (v.id === video.id ? { ...v, watchlist: next } : v))
    );

    if (adminKey) {
      try {
        await toggleCloudWatchlist(video.id, next);
      } catch {
        // Keep local toggle intact
      }
    }
  };

  const handleDismissProgress = async (video) => {
    localStorage.removeItem(`mediavault_progress_${video.id}`);
    setVideos((curr) =>
      curr.map((v) => (v.id === video.id ? { ...v, watchProgressSeconds: 0, lastWatchedAt: null } : v))
    );
    if (adminKey) {
      saveCloudWatchProgress(video.id, 0, video.durationSeconds || 0).catch(() => {});
    }
  };

  const handleRemoveVideo = async (video) => {
    if (!adminKey) {
      unlockOwner();
      return;
    }

    const confirmed = window.confirm(
      video.storageType === "CLOUD"
        ? `Permanently delete "${video.title}" and its cloud file from MediaVault?`
        : `Remove "${video.title}" from MediaVault?\n\nThe original video file will NOT be deleted.`
    );

    if (!confirmed) return;

    try {
      await deleteVideo(video.id);
      setVideos((currentVideos) => currentVideos.filter((v) => v.id !== video.id));
    } catch (error) {
      if (error.response?.status === 401) {
        lockOwner();
        alert("Owner key rejected. Please unlock again.");
        return;
      }
      console.error("Video removal failed:", error);
      alert("Could not remove this video. Please try again.");
    }
  };

  const handleVideoProgressUpdated = (videoId, progressSeconds, durationSeconds) => {
    setVideos((curr) =>
      curr.map((v) =>
        v.id === videoId
          ? {
              ...v,
              watchProgressSeconds: progressSeconds,
              durationSeconds: v.durationSeconds > 0 ? v.durationSeconds : durationSeconds || 0,
              lastWatchedAt: progressSeconds > 0 ? new Date().toISOString() : null,
            }
          : v
      )
    );
  };

  useEffect(() => {
    let active = true;
    const wakeTimer = setTimeout(() => {
      if (active) setSlowWake(true);
    }, 5000);

    getAllVideos()
      .then((data) => {
        if (active) setVideos(data);
      })
      .catch((error) => {
        console.error("Error fetching videos:", error);
        if (active) setLoadError("Unable to connect to your media library.");
      })
      .finally(() => {
        clearTimeout(wakeTimer);
        if (active) {
          setSlowWake(false);
          setLoading(false);
        }
      });

    return () => {
      active = false;
      clearTimeout(wakeTimer);
    };
  }, []);

  const filteredVideos = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return videos;
    return videos.filter((video) => {
      const hay = `${video.title || ""} ${video.seriesTitle || ""} ${video.description || ""} ${video.category || ""} ${video.releaseYear || ""}`.toLowerCase();
      return hay.includes(query);
    });
  }, [videos, searchQuery]);

  const movies = filteredVideos.filter((v) => v.category === "Movies");
  const series = filteredVideos.filter((v) => v.category === "Series");
  const myListVideos = filteredVideos.filter((v) => isInWatchlist(v));
  const recentlyAdded = [...filteredVideos].sort(
    (a, b) => new Date(b.addedAt || 0) - new Date(a.addedAt || 0)
  );

  const routeHeader = useMemo(() => {
    const path = location.pathname;
    if (path === "/movies") return { eyebrow: "CINEMA VAULT", title: "Movies" };
    if (path === "/series") return { eyebrow: "EPISODES & SEASONS", title: "TV Series" };
    if (path === "/my-list") return { eyebrow: "SAVED FOR LATER", title: "My List" };
    if (path === "/recently-added") return { eyebrow: "FRESH ADDITIONS", title: "Recently Added" };
    if (path === "/manage-library") return { eyebrow: "ADMINISTRATION", title: "Manage Library" };
    if (path.startsWith("/watch/")) return { eyebrow: "THEATER MODE", title: "Now Playing" };
    return { eyebrow: "YOUR PERSONAL LIBRARY", title: "Explore your collection" };
  }, [location.pathname]);

  const isWatching = location.pathname.startsWith("/watch/");
  const isMenuRouteActive =
    location.pathname === "/recently-added" || location.pathname === "/manage-library";

  return (
    <div className="app">
      {mobileMenuOpen && (
        <div
          className="mobile-nav-backdrop"
          aria-hidden="true"
          onClick={() => setMobileMenuPath(null)}
        />
      )}

      <aside
        className={`sidebar ${mobileMenuOpen ? "is-mobile-open" : ""} ${
          isWatching ? "is-watching" : ""
        }`}
      >
        <div className="sidebar-top-row">
          <Link to="/" className="logo" onClick={() => setMobileMenuPath(null)}>
            <span className="logo-icon">M</span>
            <span>
              MediaVault<span className="logo-dot">.</span>
            </span>
          </Link>

          <NavLink
            to="/my-list"
            className="mobile-watchlist-link"
            onClick={() => setMobileMenuPath(null)}
          >
            <UiIcon name="bookmark" size={14} />
            <span>My List</span>
          </NavLink>

          <button
            type="button"
            className={`mobile-lock-btn ${adminKey ? "unlocked" : ""}`}
            onClick={adminKey ? () => lockOwner("") : unlockOwner}
            title={adminKey ? "Owner unlocked (tap to lock)" : "Visitor mode (tap to unlock owner tools)"}
            aria-label={adminKey ? "Lock owner access" : "Unlock owner access"}
          >
            <UiIcon name={adminKey ? "unlock" : "lock"} size={15} />
          </button>

          <button
            type="button"
            className={`mobile-menu-btn ${mobileMenuOpen ? "is-open" : ""} ${
              isMenuRouteActive ? "is-route-active" : ""
            }`}
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-secondary-nav"
            onClick={() =>
              setMobileMenuPath((curr) =>
                curr === location.pathname ? null : location.pathname
              )
            }
          >
            <UiIcon name={mobileMenuOpen ? "close" : "menu"} size={18} />
          </button>
        </div>

        <div className="nav-label">DISCOVER</div>

        <nav className="sidebar-nav" onClick={() => setMobileMenuPath(null)}>
          <div className="sidebar-nav-primary">
            <NavLink to="/" end>
              <UiIcon name="home" size={17} />
              <span>Home</span>
            </NavLink>

            <NavLink to="/movies">
              <UiIcon name="film" size={17} />
              <span>Movies</span>
            </NavLink>

            <NavLink to="/series">
              <UiIcon name="tv" size={17} />
              <span>Series</span>
            </NavLink>
          </div>

          <NavLink to="/my-list" className="desktop-watchlist-link">
            <UiIcon name="bookmark" size={17} />
            <span>My List</span>
          </NavLink>

          <div id="mobile-secondary-nav" className="sidebar-nav-secondary">
            <NavLink to="/recently-added">
              <UiIcon name="clock" size={17} />
              <span>Recently Added</span>
            </NavLink>

            <NavLink to="/manage-library">
              <UiIcon name="folder" size={17} />
              <span>Manage Library</span>
            </NavLink>
          </div>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <span className="sidebar-note-icon">
              <UiIcon name="sparkles" size={17} />
            </span>
            <p>Your private hybrid cinema. Local speed meets cloud access.</p>
          </div>

          {adminKey && (
            <button type="button" className="sidebar-lock-btn" onClick={() => lockOwner("")}>
              <UiIcon name="lock" size={14} />
              <span>Lock Owner Access</span>
            </button>
          )}

          <p className="sidebar-version">MEDIAVAULT · PERSONAL EDITION</p>
        </div>
      </aside>

      <main className={`main-content ${isWatching ? "is-watch-route" : ""}`}>
        {!isWatching && (
          <header className="topbar">
            <div>
              <p className="topbar-label">{routeHeader.eyebrow}</p>
              <h1>{routeHeader.title}</h1>
            </div>

            <div className="topbar-right">
              <div className="search-box">
                <UiIcon name="search" size={16} className="search-icon" />
                <input
                  ref={searchInputRef}
                  type="text"
                  placeholder="Search titles, shows, years..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setSearchQuery("");
                      e.currentTarget.blur();
                    }
                  }}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearchQuery("")}
                  >
                    <UiIcon name="close" size={14} />
                  </button>
                ) : (
                  <kbd className="search-kbd" aria-hidden="true">/</kbd>
                )}
              </div>

              <button
                type="button"
                className={`owner-status-pill ${adminKey ? "unlocked" : ""}`}
                onClick={adminKey ? () => lockOwner("") : unlockOwner}
                title={adminKey ? "Owner unlocked (click to lock)" : "Visitor mode (click to unlock owner tools)"}
              >
                <UiIcon name={adminKey ? "unlock" : "lock"} size={14} />
                <span>{adminKey ? "Owner" : "Guest"}</span>
              </button>
            </div>
          </header>
        )}

        {loading ? (
          <div className="loading-skeleton-wrap" role="status" aria-live="polite">
            <div className={`loading-status-note ${slowWake ? "is-slow" : ""}`}>
              <span className="loading-status-spinner" aria-hidden="true" />
              <div className="loading-status-copy">
                <strong>
                  {slowWake
                    ? "Waking up the cloud server..."
                    : "Loading your personal library..."}
                </strong>
                {slowWake && (
                  <span>This can take up to 60 seconds on a cold start.</span>
                )}
              </div>
            </div>
            <div className="skeleton-hero shimmer" />
            <div className="skeleton-stats">
              <div className="skeleton-stat shimmer" />
              <div className="skeleton-stat shimmer" />
              <div className="skeleton-stat shimmer" />
            </div>
            <div className="video-grid">
              {[0, 1, 2, 3].map((n) => (
                <div key={n} className="skeleton-card">
                  <div className="skeleton-thumb shimmer" />
                  <div className="skeleton-line lg shimmer" />
                  <div className="skeleton-line sm shimmer" />
                </div>
              ))}
            </div>
          </div>
        ) : loadError ? (
          <div className="empty-state error-state">
            <div className="empty-icon-wrap danger">
              <UiIcon name="alert" size={28} />
            </div>
            <h3>Connection problem</h3>
            <p>{loadError}</p>
            <button type="button" className="primary-button" onClick={() => window.location.reload()}>
              Try Again
            </button>
          </div>
        ) : (
          <Routes>
            <Route
              path="/manage-library"
              element={
                adminKey ? (
                  <ManageLibrary
                    onScanComplete={refreshVideos}
                    onAuthError={lockOwner}
                    onLockOwner={() => lockOwner("")}
                  />
                ) : (
                  <OwnerAccess onUnlock={saveOwnerKey} authError={authError} />
                )
              }
            />

            <Route
              path="/"
              element={
                <Home
                  videos={filteredVideos}
                  onRemove={handleRemoveVideo}
                  onEdit={setEditingVideo}
                  onToggleWatchlist={handleToggleWatchlist}
                  isInWatchlist={isInWatchlist}
                  onDismissProgress={handleDismissProgress}
                  isOwner={!!adminKey}
                />
              }
            />

            <Route
              path="/movies"
              element={
                <VideoLibrary
                  videos={movies}
                  title="Movies"
                  onRemove={handleRemoveVideo}
                  onEdit={setEditingVideo}
                  onToggleWatchlist={handleToggleWatchlist}
                  isInWatchlist={isInWatchlist}
                  isOwner={!!adminKey}
                />
              }
            />

            <Route
              path="/series"
              element={
                <SeriesLibrary
                  videos={series}
                  onRemove={handleRemoveVideo}
                  onEdit={setEditingVideo}
                  onToggleWatchlist={handleToggleWatchlist}
                  isInWatchlist={isInWatchlist}
                  isOwner={!!adminKey}
                />
              }
            />

            <Route
              path="/my-list"
              element={
                <VideoLibrary
                  videos={myListVideos}
                  title="My List"
                  subtitle={`${myListVideos.length} saved video(s)`}
                  onRemove={handleRemoveVideo}
                  onEdit={setEditingVideo}
                  onToggleWatchlist={handleToggleWatchlist}
                  isInWatchlist={isInWatchlist}
                  isOwner={!!adminKey}
                  emptyTitle="Your Watchlist is empty"
                  emptyHint="Click the + button on any movie or episode card to save it here."
                />
              }
            />

            <Route
              path="/recently-added"
              element={
                <VideoLibrary
                  videos={recentlyAdded}
                  title="Recently Added"
                  onRemove={handleRemoveVideo}
                  onEdit={setEditingVideo}
                  onToggleWatchlist={handleToggleWatchlist}
                  isInWatchlist={isInWatchlist}
                  isOwner={!!adminKey}
                />
              }
            />

            <Route
              path="/watch/:id"
              element={
                <Suspense
                  fallback={
                    <div className="cinema-page">
                      <div className="cinema-player-skeleton shimmer" role="status" aria-live="polite">
                        <span>Loading Cinema Player...</span>
                      </div>
                    </div>
                  }
                >
                  <VideoPlayer
                    videos={videos}
                    isOwner={!!adminKey}
                    onProgressSync={handleVideoProgressUpdated}
                  />
                </Suspense>
              }
            />
          </Routes>
        )}

        {editingVideo && (
          <EditVideoModal
            video={editingVideo}
            onClose={() => setEditingVideo(null)}
            onSaved={(updated) => {
              const withBust = { ...updated, _thumbVersion: Date.now() };
              setVideos((curr) => curr.map((v) => (v.id === withBust.id ? withBust : v)));
            }}
            onAuthError={(msg) => {
              setEditingVideo(null);
              lockOwner(msg);
            }}
          />
        )}
      </main>
    </div>
  );
}

export default App;
