import axios from "axios";

const api = axios.create({ baseURL: `${import.meta.env.VITE_API_URL}/api`, });
const cloudApi = axios.create({ baseURL: import.meta.env.VITE_CLOUD_API_URL || "" });
export const isCloudId = (id) => String(id).startsWith("cloud:");
const rawId = (id) => isCloudId(id) ? String(id).slice(6) : id;

export const resolveCloudUrl = (url) => {
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || url.startsWith("blob:")) return url;
  const cloudBase = (import.meta.env.VITE_CLOUD_API_URL || "").replace(/\/$/, "");
  return cloudBase ? `${cloudBase}${url.startsWith("/") ? "" : "/"}${url}` : url;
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
  if (isCloudId(video.id) || video.storageType === "CLOUD") {
    if (video.thumbnailUrl) return video.thumbnailUrl;
    const cloudBase = (import.meta.env.VITE_CLOUD_API_URL || "").replace(/\/$/, "");
    return cloudBase ? `${cloudBase}/api/videos/${rawId(video.id)}/thumbnail` : "";
  }
  return `/api/videos/${video.id}/thumbnail`;
};

export const uploadCloudVideo = async (file, metadata = {}, onProgress, thumbnailBlob = null, subtitleFiles = []) => {
  if (!import.meta.env.VITE_CLOUD_API_URL) {
    throw new Error("Cloud API is not configured. Set VITE_CLOUD_API_URL in the frontend deployment.");
  }
  const form = new FormData();
  form.append("file", file);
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
  return (await cloudApi.post("/api/videos", form, {
    ...getAdminConfig(),
    onUploadProgress: (event) => {
      if (onProgress && event.total) onProgress(Math.round((event.loaded * 100) / event.total));
    },
  })).data;
};

export const uploadVideoSubtitle = async (id, file, label = "", language = "und") => {
  if (!isCloudId(id)) {
    throw new Error("Uploading subtitles is supported for cloud videos.");
  }
  const form = new FormData();
  form.append("file", file);
  if (label) form.append("label", label);
  if (language) form.append("language", language);
  return (await cloudApi.post(`/api/videos/${rawId(id)}/subtitles`, form, getAdminConfig())).data;
};

export const deleteVideoSubtitle = async (id, subId) => {
  if (!isCloudId(id)) return;
  await cloudApi.delete(`/api/videos/${rawId(id)}/subtitles/${subId}`, getAdminConfig());
};

export const deleteVideo = async (id) => {
  if (isCloudId(id)) await cloudApi.delete(`/api/videos/${rawId(id)}`, getAdminConfig());
  else await api.delete(`/videos/${id}`, getAdminConfig());
};
export const getAllFolders = async () => (await api.get("/folders", getAdminConfig())).data;
export const registerFolder = async (path) => (await api.post("/folders", { path }, getAdminConfig())).data;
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
export const startHlsPlayback = async (id) => {
  if (isCloudId(id)) throw new Error("Cloud HLS transcoding is not enabled yet. This cloud file must use a browser-compatible video codec.");
  return (await api.post(`/videos/${id}/hls`)).data;
};
export const deleteHlsSession = async (sessionId) => { if (sessionId) await api.delete(`/hls/${sessionId}`); };
export default api;

