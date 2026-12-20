import axios from "axios";

const api = axios.create({ baseURL: `${import.meta.env.VITE_API_URL}/api`, });
const cloudApi = axios.create({ baseURL: import.meta.env.VITE_CLOUD_API_URL || "" });
export const isCloudId = (id) => String(id).startsWith("cloud:");
export const rawId = (id) => isCloudId(id) ? String(id).slice(6) : id;

export const resolveCloudUrl = (url) => {
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || url.startsWith("blob:")) return url;
  const cloudBase = (import.meta.env.VITE_CLOUD_API_URL || "").replace(/\/$/, "");
  return cloudBase ? `${cloudBase}${url.startsWith("/") ? "" : "/"}${url}` : url;
};

export const resolveMediaUrl = (url, videoId) => {
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || url.startsWith("blob:")) return url;
  if (isCloudId(videoId)) return resolveCloudUrl(url);
  const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  return apiBase ? `${apiBase}${url.startsWith("/") ? "" : "/"}${url}` : url;
};

const getAdminConfig = () => {
  const key = (localStorage.getItem("mediavault_admin_key") || "").trim();
  if (!key) throw new Error("Owner access required.");
  return { headers: { "X-MediaVault-Admin-Key": key } };
};

export const verifyOwnerKey = async (key) => {
  const trimmed = (key || "").trim();
  if (!trimmed) throw new Error("Enter your MediaVault owner key.");
  const config = { headers: { "X-MediaVault-Admin-Key": trimmed } };
  if (import.meta.env.VITE_CLOUD_API_URL) {
    return (await cloudApi.get("/api/videos/auth/verify", config)).data;
  }
  await api.get("/folders", config);
  return { authenticated: true };
};

const fetchCloudVideosWithRetry = async (retries = 2) => {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return (await cloudApi.get("/api/videos", { timeout: 65000 })).data;
    } catch (err) {
      const status = err.response?.status;
      const transient = !status || status === 502 || status === 503 || status === 504;
      if (!transient || attempt === retries) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  }
  return [];
};

export const getAllVideos = async () => {
  const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  const cloudBase = (import.meta.env.VITE_CLOUD_API_URL || "").replace(/\/$/, "");
  // On a cloud-only deployment both variables may point to the same service.
  // Do not fetch the same /api/videos collection twice or mislabel cloud IDs.
  if (cloudBase && apiBase === cloudBase) {
    return fetchCloudVideosWithRetry();
  }
  const [localResult, cloudResult] = await Promise.allSettled([
    api.get("/videos", { timeout: 15000 }),
    cloudBase ? fetchCloudVideosWithRetry() : Promise.resolve([]),
  ]);
  const local = localResult.status === "fulfilled" ? localResult.value.data.map(v => ({ ...v, storageType: "LOCAL" })) : [];
  const cloud = cloudResult.status === "fulfilled" ? cloudResult.value : [];
  if (localResult.status === "rejected" && cloudResult.status === "rejected") throw localResult.reason;
  return [...cloud, ...local].sort((a,b) => new Date(b.addedAt || 0) - new Date(a.addedAt || 0));
};


export const getThumbnailUrl = (video) => {
  if (!video) return "";
  const bust = video._thumbVersion ? `?v=${video._thumbVersion}` : "";
  if (isCloudId(video.id) || video.storageType === "CLOUD") {
    if (video.thumbnailUrl) return video.thumbnailUrl;
    const cloudBase = (import.meta.env.VITE_CLOUD_API_URL || "").replace(/\/$/, "");
    return cloudBase ? `${cloudBase}/api/videos/${rawId(video.id)}/thumbnail${bust}` : "";
  }
  if (video.thumbnailUrl) return video.thumbnailUrl;
  const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  return `${apiBase}/api/videos/${video.id}/thumbnail${bust}`;
};

const putChunkToPresignedUrl = (url, blob, contentType, onChunkProgress) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (contentType) {
      xhr.setRequestHeader("Content-Type", contentType);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onChunkProgress) {
        onChunkProgress(event.loaded);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const eTag = xhr.getResponseHeader("ETag") || xhr.getResponseHeader("etag") || "";
        resolve(eTag);
      } else {
        reject(new Error(`Storage upload failed with HTTP ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error("Direct upload to cloud storage failed (network or CORS error)."));
    xhr.ontimeout = () => reject(new Error("Upload chunk timed out. Please retry."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.send(blob);
  });

const putChunkWithRetry = async (url, blob, contentType, onChunkProgress, maxAttempts = 3) => {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await putChunkToPresignedUrl(url, blob, contentType, onChunkProgress);
    } catch (err) {
      lastError = err;
      if (onChunkProgress) onChunkProgress(0);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw lastError;
};

export const uploadCloudVideo = async (file, metadata = {}, onProgress, thumbnailBlob = null, subtitleFiles = []) => {
  if (!import.meta.env.VITE_CLOUD_API_URL) {
    throw new Error("Cloud API is not configured. Set VITE_CLOUD_API_URL in the frontend deployment.");
  }

  const adminConfig = getAdminConfig();
  const init = (await cloudApi.post(
    "/api/videos/direct-upload/init",
    {
      filename: file.name,
      contentType: file.type || "",
      size: file.size,
    },
    adminConfig
  )).data;

  let completedParts = null;
  try {
    if (init.mode === "single") {
      await putChunkWithRetry(init.uploadUrl, file, init.contentType, (loaded) => {
        if (onProgress && file.size > 0) {
          onProgress(Math.min(99, Math.round((loaded * 100) / file.size)));
        }
      });
    } else {
      const parts = Array.isArray(init.parts) ? init.parts : [];
      const loadedByPart = new Array(parts.length).fill(0);
      completedParts = [];
      let nextIndex = 0;

      const reportProgress = () => {
        if (!onProgress || file.size <= 0) return;
        const totalLoaded = loadedByPart.reduce((sum, val) => sum + val, 0);
        onProgress(Math.min(99, Math.round((totalLoaded * 100) / file.size)));
      };

      const runWorker = async () => {
        while (nextIndex < parts.length) {
          const idx = nextIndex++;
          const part = parts[idx];
          const start = (part.partNumber - 1) * init.partSize;
          const end = Math.min(file.size, start + init.partSize);
          const chunk = file.slice(start, end);
          const eTag = await putChunkWithRetry(part.url, chunk, null, (loaded) => {
            loadedByPart[idx] = Math.min(end - start, loaded);
            reportProgress();
          });
          loadedByPart[idx] = end - start;
          reportProgress();
          if (!eTag) {
            throw new Error("Cloud storage did not expose ETag header for uploaded part.");
          }
          completedParts.push({ partNumber: part.partNumber, eTag });
        }
      };

      const workerCount = Math.min(2, Math.max(1, parts.length));
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }
  } catch (err) {
    if (init.mode === "multipart" && init.uploadId) {
      cloudApi.post(
        "/api/videos/direct-upload/abort",
        { objectKey: init.objectKey, uploadId: init.uploadId },
        adminConfig
      ).catch(() => {});
    }
    throw err;
  }

  const form = new FormData();
  form.append("objectKey", init.objectKey);
  form.append("mode", init.mode);
  if (init.uploadId) {
    form.append("uploadId", init.uploadId);
  }
  if (completedParts) {
    form.append("partsJson", JSON.stringify(completedParts));
  }
  form.append("originalFilename", file.name);
  form.append("contentType", init.contentType || file.type || "application/octet-stream");
  form.append("size", String(file.size));
  if (thumbnailBlob) {
    form.append("thumbnail", thumbnailBlob, "thumbnail.jpg");
  }
  if (Array.isArray(subtitleFiles)) {
    subtitleFiles.forEach((sub) => {
      if (sub) form.append("subtitles", sub);
    });
  }
  form.append("title", metadata.title || file.name);
  form.append("description", metadata.description || "");
  form.append("category", metadata.category || "Uncategorized");
  if (metadata.seriesTitle) form.append("seriesTitle", metadata.seriesTitle);
  if (metadata.seasonNumber) form.append("seasonNumber", String(metadata.seasonNumber));
  if (metadata.episodeNumber) form.append("episodeNumber", String(metadata.episodeNumber));
  if (metadata.releaseYear) form.append("releaseYear", String(metadata.releaseYear));
  if (metadata.posterUrl) form.append("posterUrl", metadata.posterUrl);

  const completed = (await cloudApi.post("/api/videos/direct-upload/complete", form, {
    ...adminConfig,
    timeout: 120000,
  })).data;
  if (onProgress) onProgress(100);
  return completed;
};

export const getVideoSubtitles = async (id) => {
  if (isCloudId(id)) {
    return (await cloudApi.get(`/api/videos/${rawId(id)}/subtitles`)).data;
  }
  return (await api.get(`/videos/${id}/subtitles`)).data;
};

export const uploadVideoSubtitle = async (id, file, label = "", language = "und") => {
  const form = new FormData();
  form.append("file", file);
  if (label) form.append("label", label);
  if (language) form.append("language", language);
  if (isCloudId(id)) {
    return (await cloudApi.post(`/api/videos/${rawId(id)}/subtitles`, form, getAdminConfig())).data;
  }
  return (await api.post(`/videos/${id}/subtitles`, form, getAdminConfig())).data;
};

export const deleteVideoSubtitle = async (id, subId) => {
  if (isCloudId(id)) {
    await cloudApi.delete(`/api/videos/${rawId(id)}/subtitles/${subId}`, getAdminConfig());
    return;
  }
  await api.delete(`/videos/${id}/subtitles/${subId}`, getAdminConfig());
};

export const deleteVideo = async (id) => {
  if (isCloudId(id)) await cloudApi.delete(`/api/videos/${rawId(id)}`, getAdminConfig());
  else await api.delete(`/videos/${id}`, getAdminConfig());
};
export const getCloudStorageInfo = async () => {
  return (await cloudApi.get("/api/videos/storage", getAdminConfig())).data;
};
export const updateCloudStorageQuota = async (quotaGb) => {
  return (await cloudApi.post("/api/videos/storage/quota", { quotaGb }, getAdminConfig())).data;
};
export const getLocalStorageInfo = async () => {
  return (await api.get("/videos/storage", getAdminConfig())).data;
};
export const updateLocalStorageQuota = async (quotaGb) => {
  return (await api.post("/videos/storage/quota", { quotaGb }, getAdminConfig())).data;
};
export const updateCloudVideoMetadata = async (id, payload = {}) => {
  const form = new FormData();
  form.append("title", payload.title || "");
  form.append("description", payload.description || "");
  form.append("category", payload.category || "Uncategorized");
  form.append("seriesTitle", payload.seriesTitle || "");
  if (payload.seasonNumber) form.append("seasonNumber", String(payload.seasonNumber));
  if (payload.episodeNumber) form.append("episodeNumber", String(payload.episodeNumber));
  if (payload.releaseYear) form.append("releaseYear", String(payload.releaseYear));
  if (payload.posterUrl) form.append("posterUrl", payload.posterUrl);
  if (payload.clearPoster) form.append("clearPoster", "true");
  if (payload.thumbnailFile) form.append("thumbnail", payload.thumbnailFile);
  if (isCloudId(id)) {
    return (await cloudApi.post(`/api/videos/${rawId(id)}/update`, form, {
      ...getAdminConfig(),
      timeout: 60000,
    })).data;
  }
  return (await api.post(`/videos/${id}/update`, form, {
    ...getAdminConfig(),
    timeout: 60000,
  })).data;
};
export const saveCloudWatchProgress = async (id, progressSeconds, durationSeconds = 0) => {
  const key = (localStorage.getItem("mediavault_admin_key") || "").trim();
  if (!key) return null;
  const payload = {
    progressSeconds: Math.max(0, Math.floor(progressSeconds || 0)),
    durationSeconds: Math.max(0, Math.floor(durationSeconds || 0)),
  };
  const cfg = { headers: { "X-MediaVault-Admin-Key": key }, timeout: 10000 };
  if (isCloudId(id)) {
    return (await cloudApi.post(`/api/videos/${rawId(id)}/progress`, payload, cfg)).data;
  }
  return (await api.post(`/videos/${id}/progress`, payload, cfg)).data;
};
export const toggleCloudWatchlist = async (id, watchlist) => {
  if (isCloudId(id)) {
    return (await cloudApi.post(
      `/api/videos/${rawId(id)}/watchlist`,
      { watchlist: Boolean(watchlist) },
      getAdminConfig()
    )).data;
  }
  return (await api.post(
    `/videos/${id}/watchlist`,
    { watchlist: Boolean(watchlist) },
    getAdminConfig()
  )).data;
};
export const searchOnlineMetadata = async (query, type = "all") => {
  const params = new URLSearchParams({ query: String(query || ""), type: String(type || "all") });
  if (import.meta.env.VITE_CLOUD_API_URL) {
    try {
      return (await cloudApi.get(`/api/videos/metadata/search?${params.toString()}`, getAdminConfig())).data;
    } catch (err) {
      if (err.response?.status === 401 || !import.meta.env.VITE_API_URL) throw err;
    }
  }
  return (await api.get(`/videos/metadata/search?${params.toString()}`, getAdminConfig())).data;
};
export const getAllFolders = async () => (await api.get("/folders", getAdminConfig())).data;
export const registerFolder = async (path) => (await api.post("/folders", { path }, getAdminConfig())).data;
export const deleteFolder = async (id) => (await api.delete(`/folders/${id}`, getAdminConfig())).data;
export const scanVideos = async () => (await api.post("/videos/scan", {}, getAdminConfig())).data;
export const getPlaybackInfo = async (id) => {
  if (isCloudId(id)) return (await cloudApi.get(`/api/videos/${rawId(id)}/playback`)).data;
  return (await api.get(`/videos/${id}/playback`)).data;
};
export const getDownloadUrl = (id) => {
  if (isCloudId(id)) return resolveCloudUrl(`/api/videos/${rawId(id)}/download`);
  const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  return `${apiBase}/api/videos/${id}/stream`;
};
export const startHlsPlayback = async (id, { height = 0, start = 0, audioStream = -1 } = {}) => {
  const params = new URLSearchParams({
    height: String(Math.max(0, Math.round(height || 0))),
    start: String(Math.max(0, Number(start) || 0).toFixed(2)),
    audioStream: String(Number.isInteger(audioStream) ? audioStream : -1),
  });
  if (isCloudId(id)) {
    return (await cloudApi.post(`/api/videos/${rawId(id)}/hls?${params.toString()}`, null, { timeout: 25000 })).data;
  }
  return (await api.post(`/videos/${id}/hls?${params.toString()}`, null, { timeout: 25000 })).data;
};
export const deleteHlsSession = async (sessionId, isCloud = false, keepalive = false) => {
  if (!sessionId) return;
  if (isCloud) {
    const url = resolveCloudUrl(`/api/hls/${sessionId}`);
    if (keepalive && typeof fetch === "function") {
      fetch(url, { method: "DELETE", keepalive: true }).catch(() => {});
      return;
    }
    await cloudApi.delete(`/api/hls/${sessionId}`);
    return;
  }
  if (keepalive && typeof fetch === "function") {
    const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
    fetch(`${apiBase}/api/hls/${sessionId}`, { method: "DELETE", keepalive: true }).catch(() => {});
    return;
  }
  await api.delete(`/hls/${sessionId}`);
};
export default api;

