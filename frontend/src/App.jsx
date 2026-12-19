import { useEffect, useMemo, useState } from "react";
import { Routes, Route, NavLink, Link } from "react-router-dom";
import { useRef } from "react";

import {
  getAllVideos,
  getAllFolders,
  registerFolder,
  scanVideos,
  deleteVideo,
  uploadCloudVideo,
  verifyOwnerKey,
  getThumbnailUrl,
  getCloudStorageInfo,
  updateCloudStorageQuota,
} from "./services/api";

import VideoPlayer from "./pages/VideoPlayer";
import "./App.css";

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

function VideoCard({ video, index, onRemove, isOwner }) {
  const gradients = [
    "gradient-purple",
    "gradient-blue",
    "gradient-pink",
    "gradient-orange",
    "gradient-green",
  ];
  const thumbnailUrl = getThumbnailUrl(video);

  return (
    <div className="video-card">
      <Link to={`/watch/${video.id}`} className="video-card-link">
        <div className={`video-thumbnail ${gradients[index % gradients.length]}`}>
          {thumbnailUrl && (
            <img
              src={thumbnailUrl}
              alt={video.title}
              className="video-thumbnail-image"
              loading="lazy"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
          )}

          <span className="play-icon">▶</span>

          <span className="thumbnail-category">
            {video.category || "Video"}
          </span>
        </div>

        <div className="video-info">
          <h3>{video.title}</h3>
          <p>{video.category || "Uncategorized"}</p>
        </div>
      </Link>

      {isOwner && (
        <button
          className="remove-video-button"
          onClick={() => onRemove(video)}
          title="Remove from library"
        >
          Remove
        </button>
      )}
    </div>
  );
}

function VideoLibrary({ videos, title, onRemove, isOwner }) {
  return (
    <section className="library">
      <div className="section-heading">
        <div>
          <h2>{title}</h2>
          <p>{videos.length} videos in your collection</p>
        </div>
      </div>

      {videos.length === 0 ? (
        <div className="empty-state">
          <span>🎬</span>
          <h3>No videos found</h3>
          <p>Your collection is waiting for something to play.</p>
        </div>
      ) : (
        <div className="video-grid">
          {videos.map((video, index) => (
            <VideoCard
              key={video.id}
              video={video}
              index={index}
              onRemove={onRemove}
              isOwner={isOwner}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function Home({ videos, onRemove, isOwner }) {
  const featured = videos[0];

  return (
    <>
      <section className="hero">
        <div className="hero-content">
          <span className="eyebrow">YOUR PERSONAL STREAMING SPACE</span>

          <h2>
            Your entertainment.
            <br />
            Your universe.
          </h2>

          <p>
            One home for every movie, every episode and every story.
          </p>

          {featured && (
            <Link to={`/watch/${featured.id}`} className="primary-button">
              ▶ &nbsp; Start Watching
            </Link>
          )}
        </div>

        <div className="hero-decoration">
          <div className="hero-orbit orbit-one" />
          <div className="hero-orbit orbit-two" />
          <div className="hero-symbol">▶</div>
        </div>
      </section>

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-icon">🎬</span>
          <div>
            <h3>{videos.length}</h3>
            <p>Total Videos</p>
          </div>
        </div>

        <div className="stat-card">
          <span className="stat-icon">🎞️</span>
          <div>
            <h3>{videos.filter(v => v.category === "Movies").length}</h3>
            <p>Movies</p>
          </div>
        </div>

        <div className="stat-card">
          <span className="stat-icon">📺</span>
          <div>
            <h3>{videos.filter(v => v.category === "Series").length}</h3>
            <p>Series</p>
          </div>
        </div>
      </div>

      <VideoLibrary
        videos={videos}
        title="Your Collection"
        onRemove={onRemove}
        isOwner={isOwner}
      />
    </>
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
  const cloudMode = Boolean(import.meta.env.VITE_CLOUD_API_URL);
  const fileInput = useRef(null);
  const subFileInput = useRef(null);
  const [folders, setFolders] = useState([]);
  const [folderPath, setFolderPath] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [uploadFiles, setUploadFiles] = useState([]);
  const [subtitleFiles, setSubtitleFiles] = useState([]);
  const [uploadCategory, setUploadCategory] = useState("Movies");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);

  const [storageInfo, setStorageInfo] = useState(null);
  const [storageLoading, setStorageLoading] = useState(cloudMode);
  const [storageError, setStorageError] = useState("");
  const [editingQuota, setEditingQuota] = useState(false);
  const [quotaInputGb, setQuotaInputGb] = useState("10");
  const [savingQuota, setSavingQuota] = useState(false);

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
      setStorageError(err.response?.data?.message || "Could not load Backblaze B2 storage usage.");
    } finally {
      setStorageLoading(false);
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
          : "Unable to load registered folders."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (cloudMode) {
      let active = true;
      setStorageLoading(true);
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
          setStorageError(err.response?.data?.message || "Could not load Backblaze B2 storage usage.");
        })
        .finally(() => {
          if (active) setStorageLoading(false);
        });
      return () => { active = false; };
    }
    let active = true;
    getAllFolders()
      .then(data => { if (active) setFolders(data); })
      .catch(err => {
        if (active) setError(err.response?.status === 401
          ? "Invalid owner key. Please unlock management again."
          : "Unable to load registered folders.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [cloudMode]);

  const handleSaveQuota = async (e) => {
    e.preventDefault();
    const parsed = Number(quotaInputGb);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100000) {
      setStorageError("Enter a valid storage limit between 0.1 and 100000 GB.");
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
      setError(
        err.response?.data?.detail ||
        err.response?.data?.message ||
        "Could not register folder. Check the path and owner key."
      );
    } finally {
      setBusy(false);
    }
  };

  const captureVideoThumbnail = (file) => new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const finish = (blob) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      resolve(blob);
    };
    const timer = setTimeout(() => finish(null), 3500);
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const targetTime = Number.isFinite(video.duration) && video.duration > 1.5
        ? Math.min(2, video.duration * 0.1)
        : 0;
      video.currentTime = targetTime;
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
    video.src = url;
  });

  const handleCloudUpload = async (e) => {
    e.preventDefault();
    if (!uploadFiles.length) {
      setError("Choose at least one video file to upload.");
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
        const baseProgress = (index / uploadFiles.length) * 100;
        const thumbnailBlob = await captureVideoThumbnail(file);
        await uploadCloudVideo(
          file,
          { title: file.name.replace(/\.[^.]+$/, ""), description: uploadDescription, category: uploadCategory },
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

  const handleScan = async () => {
    setBusy(true);
    setMessage("Scanning registered folders. Please wait...");
    setError("");

    try {
      const result = await scanVideos();
      await onScanComplete();
      setMessage(result || "Library scan completed successfully.");
    } catch (err) {
      setError(
        err.response?.data?.detail ||
        "Library scanning failed. Check the backend."
      );
      setMessage("");
    } finally {
      setBusy(false);
    }
  };

  const selectedTotalBytes =
    uploadFiles.reduce((sum, file) => sum + file.size, 0) +
    subtitleFiles.reduce((sum, file) => sum + file.size, 0);
  const exceedsRemaining = Boolean(
    storageInfo && selectedTotalBytes > 0 && selectedTotalBytes > storageInfo.remainingBytes
  );
  const usedPercent = storageInfo ? Math.min(100, Math.max(0, storageInfo.usedPercent || 0)) : 0;
  const barTone = usedPercent >= 95 ? "critical" : usedPercent >= 80 ? "warn" : "ok";

  return (
    <section className="library-manager">
      <div className="section-heading">
        <div>
          <h2>Manage Library</h2>
          <p>{cloudMode ? "Upload videos to your cloud collection." : "Add folders and scan your media collection."}</p>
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
                  ? `Backblaze B2 bucket: ${storageInfo.bucket} · ${storageInfo.objectCount} file(s)`
                  : "Live storage usage from Backblaze B2."}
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
              <label htmlFor="storage-quota-gb">Total storage limit (GB):</label>
              <input
                id="storage-quota-gb"
                type="number"
                step="0.1"
                min="0.1"
                max="100000"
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
            <p className="manager-hint">Checking Backblaze B2 bucket usage...</p>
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
                    {storageInfo.quotaBytes === 10_000_000_000 ? "10 GB B2 free cap" : "Configured B2 cap"}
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

      <div className="manager-panel">
        <h3>Upload videos to cloud</h3>
        <p className="manager-hint">Videos are stored privately in Backblaze B2 and their details are saved in your cloud library.</p>
        <form onSubmit={handleCloudUpload} className="cloud-upload-form">
          <label className="upload-label" htmlFor="cloud-video-files">Choose video files</label>
          <input ref={fileInput} id="cloud-video-files" type="file" disabled={busy} accept="video/*,.mkv,.avi,.mov,.mp4,.webm" multiple onChange={(e) => setUploadFiles(Array.from(e.target.files || []))} />
          {uploadFiles.length > 0 && (
            <p className="manager-hint">
              {uploadFiles.length} file(s) selected · {formatCloudBytes(selectedTotalBytes)} total
            </p>
          )}
          {exceedsRemaining && (
            <div className="storage-warning" role="alert">
              Selected files ({formatCloudBytes(selectedTotalBytes)}) exceed your remaining{" "}
              {formatCloudBytes(storageInfo.remainingBytes)} storage limit. Free up space, enable billing on B2, or update your limit.
            </div>
          )}
          {uploadFiles.length > 0 && (
            <ul className="manager-hint" aria-label="Files awaiting upload">
              {uploadFiles.map((file, index) => <li key={`${file.name}-${index}`}>{file.name}</li>)}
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
          <label className="upload-label" htmlFor="upload-description">Description (optional)</label>
          <textarea id="upload-description" value={uploadDescription} onChange={(e) => setUploadDescription(e.target.value)} placeholder="Add a description for these videos" rows="3" />
          <button className="primary-button" disabled={busy || uploadFiles.length === 0}>{uploading ? `Uploading ${uploadProgress}%` : "Upload to Cloud"}</button>
          {uploading && <progress className="upload-progress" max="100" value={uploadProgress} />}
        </form>
      </div>

      {!cloudMode && <><div className="manager-panel">
        <h3>Register a media folder</h3>

        <form onSubmit={handleAddFolder} className="folder-form">
          <input
            type="text"
            value={folderPath}
            onChange={(e) => setFolderPath(e.target.value)}
            placeholder="Enter media folder path"
          />

          <button className="primary-button" disabled={busy}>
            Add Folder
          </button>
        </form>

        <p className="manager-hint">
          Folders must be inside your configured MediaVaultLibrary directory.
        </p>
      </div>

      <div className="manager-panel">
        <div className="section-heading">
          <div>
            <h3>Registered Folders</h3>
            <p>{folders.length} folders registered</p>
          </div>

          <button
            className="primary-button"
            onClick={handleScan}
            disabled={busy || folders.length === 0}
          >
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
                <div className="folder-icon">📁</div>
                <div>
                  <h4>{folder.name}</h4>
                  <p>{folder.path}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      </>}
      {message && <div className="manager-message" role="status">{message}</div>}
      {error && <div className="manager-error">{error}</div>}
    </section>
  );
}

function App() {
  const [videos, setVideos] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [slowWake, setSlowWake] = useState(false);
  const [loadError, setLoadError] = useState("");

  const [adminKey, setAdminKey] = useState(
    () => (localStorage.getItem("mediavault_admin_key") || "").trim()
  );
  const [authError, setAuthError] = useState("");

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

  const lockOwner = (reason = "") => {
    localStorage.removeItem("mediavault_admin_key");
    setAdminKey("");
    setAuthError(typeof reason === "string" ? reason : "");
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

      setVideos((currentVideos) =>
        currentVideos.filter((v) => v.id !== video.id)
      );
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

    return videos.filter(video =>
      (video.title || "").toLowerCase().includes(query)
    );
  }, [videos, searchQuery]);

  const movies = filteredVideos.filter(v => v.category === "Movies");
  const series = filteredVideos.filter(v => v.category === "Series");

  const recentlyAdded = [...filteredVideos].sort(
    (a, b) => new Date(b.addedAt) - new Date(a.addedAt)
  );

  return (
    <div className="app">
      <aside className="sidebar">
        <Link to="/" className="logo">
          <span className="logo-icon">M</span>
          <span>
            MediaVault<span className="logo-dot">.</span>
          </span>
        </Link>

        <div className="nav-label">MENU</div>

        <nav>
          <NavLink to="/" end>
            <span>⌂</span> Home
          </NavLink>

          <NavLink to="/movies">
            <span>▣</span> Movies
          </NavLink>

          <NavLink to="/series">
            <span>▤</span> Series
          </NavLink>

          <NavLink to="/recently-added">
            <span>◷</span> Recently Added
          </NavLink>

          <NavLink to="/manage-library">
            <span>📁</span> Manage Library
          </NavLink>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <span>✦</span>
            <p>Your media. Your space. Your rules.</p>
          </div>

          {adminKey && (
            <button className="remove-video-button" onClick={lockOwner}>
              Lock Owner Access
            </button>
          )}

          <p className="sidebar-version">
            MEDIAVAULT · PERSONAL EDITION
          </p>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <p className="topbar-label">YOUR PERSONAL LIBRARY</p>
            <h1>Explore your collection</h1>
          </div>

          <div className="topbar-right">
            <div className="search-box">
              <span>🔍</span>

              <input
                type="text"
                placeholder="Search videos..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />

              {searchQuery && (
                <button onClick={() => setSearchQuery("")}>×</button>
              )}
            </div>

            <div className="profile">MV</div>
          </div>
        </header>

        {loading ? (
          <div className="empty-state" role="status" aria-live="polite">
            <div className="loading-spinner" aria-hidden="true" />
            <h3>Loading your library...</h3>
            <p>
              {slowWake
                ? "Waking up the cloud server — this can take up to 60 seconds on a cold start."
                : "Fetching your videos from cloud storage."}
            </p>
          </div>
        ) : loadError ? (
          <div className="empty-state error-state">
            <span>⚠</span>
            <h3>Connection problem</h3>
            <p>{loadError}</p>

            <button
              className="primary-button"
              onClick={() => window.location.reload()}
            >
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
                  isOwner={!!adminKey}
                />
              }
            />

            <Route
              path="/series"
              element={
                <VideoLibrary
                  videos={series}
                  title="Series"
                  onRemove={handleRemoveVideo}
                  isOwner={!!adminKey}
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
                  isOwner={!!adminKey}
                />
              }
            />

            <Route path="/watch/:id" element={<VideoPlayer videos={videos} isOwner={!!adminKey} />} />
          </Routes>
        )}
      </main>
    </div>
  );
}

export default App;
