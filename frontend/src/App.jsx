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
} from "./services/api";

import VideoPlayer from "./pages/VideoPlayer";
import "./App.css";

function VideoCard({ video, index, onRemove, isOwner }) {
  const gradients = [
    "gradient-purple",
    "gradient-blue",
    "gradient-pink",
    "gradient-orange",
    "gradient-green",
  ];

  return (
    <div className="video-card">
      <Link to={`/watch/${video.id}`} className="video-card-link">
        <div className={`video-thumbnail ${gradients[index % gradients.length]}`}>
          <img
            src={`/api/videos/${video.id}/thumbnail`}
            alt={video.title}
            className="video-thumbnail-image"
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
          />

          <span className="play-icon">â–¶</span>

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
          <span>ðŸŽ¬</span>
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
              â–¶ &nbsp; Start Watching
            </Link>
          )}
        </div>

        <div className="hero-decoration">
          <div className="hero-orbit orbit-one" />
          <div className="hero-orbit orbit-two" />
          <div className="hero-symbol">â–¶</div>
        </div>
      </section>

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-icon">ðŸŽ¬</span>
          <div>
            <h3>{videos.length}</h3>
            <p>Total Videos</p>
          </div>
        </div>

        <div className="stat-card">
          <span className="stat-icon">ðŸŽžï¸</span>
          <div>
            <h3>{videos.filter(v => v.category === "Movies").length}</h3>
            <p>Movies</p>
          </div>
        </div>

        <div className="stat-card">
          <span className="stat-icon">ðŸ“º</span>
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

function OwnerAccess({ onUnlock }) {
  return (
    <section className="library-manager">
      <div className="manager-panel">
        <h2>Owner access required</h2>
        <p>Library management is restricted to the owner.</p>

        <button className="primary-button" onClick={onUnlock}>
          Unlock Management
        </button>
      </div>
    </section>
  );
}

function ManageLibrary({ onScanComplete }) {
  const cloudMode = Boolean(import.meta.env.VITE_CLOUD_API_URL);
  const fileInput = useRef(null);
  const [folders, setFolders] = useState([]);
  const [folderPath, setFolderPath] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [uploadFiles, setUploadFiles] = useState([]);
  const [uploadCategory, setUploadCategory] = useState("Movies");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);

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
    if (cloudMode) return;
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
        await uploadCloudVideo(
          file,
          { title: file.name.replace(/\.[^.]+$/, ""), description: uploadDescription, category: uploadCategory },
          (percent) => setUploadProgress(Math.round(baseProgress + percent / uploadFiles.length))
        );
        completed++;
      }
      setUploadFiles([]);
      if (fileInput.current) fileInput.current.value = "";
      setUploadDescription("");
      setUploadProgress(100);
      setMessage(`Successfully uploaded ${uploadFiles.length} video(s) to cloud storage.`);
    } catch (err) {
      setUploadFiles(uploadFiles.slice(completed));
      if (fileInput.current) fileInput.current.value = "";
      const detail = err.response?.data?.message || err.response?.data?.detail || err.message || "Cloud upload failed.";
      setError(`${completed} of ${uploadFiles.length} uploaded. ${detail} Remaining files can be retried.`);
      setMessage("");
    } finally {
      if (completed > 0) {
        try {
          await onScanComplete();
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

  return (
    <section className="library-manager">
      <div className="section-heading">
        <div>
          <h2>Manage Library</h2>
          <p>{cloudMode ? "Upload videos to your cloud collection." : "Add folders and scan your media collection."}</p>
        </div>
      </div>

      <div className="manager-panel">
        <h3>Upload videos to cloud</h3>
        <p className="manager-hint">Videos are stored privately in Backblaze B2 and their details are saved in your cloud library.</p>
        <form onSubmit={handleCloudUpload} className="cloud-upload-form">
          <label className="upload-label" htmlFor="cloud-video-files">Choose video files</label>
          <input ref={fileInput} id="cloud-video-files" type="file" disabled={busy} accept="video/*,.mkv,.avi,.mov,.mp4,.webm" multiple onChange={(e) => setUploadFiles(Array.from(e.target.files || []))} />
          {uploadFiles.length > 0 && <p className="manager-hint">{uploadFiles.length} file(s) selected Â· {(uploadFiles.reduce((sum, file) => sum + file.size, 0) / (1024 ** 3)).toFixed(2)} GB total</p>}
          {uploadFiles.length > 0 && (
            <ul className="manager-hint" aria-label="Files awaiting upload">
              {uploadFiles.map((file, index) => <li key={`${file.name}-${index}`}>{file.name}</li>)}
            </ul>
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
                <div className="folder-icon">ðŸ“</div>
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
  const [loadError, setLoadError] = useState("");

  const [adminKey, setAdminKey] = useState(
    () => localStorage.getItem("mediavault_admin_key") || ""
  );

  const refreshVideos = async () => {
    const data = await getAllVideos();
    setVideos(data);
  };

  const unlockOwner = () => {
    const key = window.prompt("Enter your MediaVault owner key:");

    if (!key) return;

    localStorage.setItem("mediavault_admin_key", key);
    setAdminKey(key);
  };

  const lockOwner = () => {
    localStorage.removeItem("mediavault_admin_key");
    setAdminKey("");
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
    getAllVideos()
      .then(data => setVideos(data))
      .catch(error => {
        console.error("Error fetching videos:", error);
        setLoadError("Unable to connect to your media library.");
      })
      .finally(() => setLoading(false));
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
            <span>âŒ‚</span> Home
          </NavLink>

          <NavLink to="/movies">
            <span>â–£</span> Movies
          </NavLink>

          <NavLink to="/series">
            <span>â–¤</span> Series
          </NavLink>

          <NavLink to="/recently-added">
            <span>â—·</span> Recently Added
          </NavLink>

          <NavLink to="/manage-library">
            <span>ðŸ“</span> Manage Library
          </NavLink>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <span>âœ¦</span>
            <p>Your media. Your space. Your rules.</p>
          </div>

          {adminKey && (
            <button className="remove-video-button" onClick={lockOwner}>
              Lock Owner Access
            </button>
          )}

          <p className="sidebar-version">
            MEDIAVAULT Â· PERSONAL EDITION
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
              <span>âŒ•</span>

              <input
                type="text"
                placeholder="Search videos..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />

              {searchQuery && (
                <button onClick={() => setSearchQuery("")}>Ã—</button>
              )}
            </div>

            <div className="profile">MV</div>
          </div>
        </header>

        {loading ? (
          <div className="empty-state">
            <span>â—Œ</span>
            <h3>Loading your library...</h3>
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
                  <ManageLibrary onScanComplete={refreshVideos} />
                ) : (
                  <OwnerAccess onUnlock={unlockOwner} />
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

            <Route path="/watch/:id" element={<VideoPlayer />} />
          </Routes>
        )}
      </main>
    </div>
  );
}

export default App;
