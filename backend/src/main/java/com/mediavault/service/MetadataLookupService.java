package com.mediavault.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

@Service
public class MetadataLookupService {

    private final String tmdbApiKey;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    public MetadataLookupService(@Value("${TMDB_API_KEY:}") String tmdbApiKey) {
        this.tmdbApiKey = tmdbApiKey == null ? "" : tmdbApiKey.trim();
    }

    public List<Map<String, Object>> search(String query, String type) {
        String q = query == null ? "" : query.trim();
        if (q.length() < 2) {
            return List.of();
        }

        List<Map<String, Object>> results = new ArrayList<>();
        if (!tmdbApiKey.isEmpty()) {
            try {
                String encoded = URLEncoder.encode(q, StandardCharsets.UTF_8);
                String tmdbUrl = "https://api.themoviedb.org/3/search/multi?api_key="
                        + URLEncoder.encode(tmdbApiKey, StandardCharsets.UTF_8)
                        + "&query=" + encoded + "&include_adult=false";
                HttpRequest req = HttpRequest.newBuilder(URI.create(tmdbUrl))
                        .timeout(Duration.ofSeconds(8))
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    JsonNode items = root.get("results");
                    if (items != null && items.isArray()) {
                        for (JsonNode item : items) {
                            String mediaType = jsonText(item, "media_type");
                            if (!"movie".equals(mediaType) && !"tv".equals(mediaType)) continue;
                            if ("movie".equals(type) && !"movie".equals(mediaType)) continue;
                            if ("series".equals(type) && !"tv".equals(mediaType)) continue;
                            String title = "tv".equals(mediaType)
                                    ? jsonText(item, "name")
                                    : jsonText(item, "title");
                            String dateStr = "tv".equals(mediaType)
                                    ? jsonText(item, "first_air_date")
                                    : jsonText(item, "release_date");
                            Integer year = parseYear(dateStr);
                            String posterPath = jsonText(item, "poster_path");
                            String poster = posterPath.isEmpty() ? "" : "https://image.tmdb.org/t/p/w500" + posterPath;
                            Map<String, Object> entry = new LinkedHashMap<>();
                            entry.put("title", title);
                            entry.put("releaseYear", year);
                            entry.put("category", "tv".equals(mediaType) ? "Series" : "Movies");
                            entry.put("description", jsonText(item, "overview"));
                            entry.put("posterUrl", poster);
                            entry.put("source", "TMDB");
                            results.add(entry);
                            if (results.size() >= 8) break;
                        }
                    }
                    if (!results.isEmpty()) return results;
                }
            } catch (Exception ignored) {
            }
        }

        String encoded = URLEncoder.encode(q, StandardCharsets.UTF_8);
        if (!"series".equalsIgnoreCase(type)) {
            try {
                String slug = q.toLowerCase(Locale.ROOT)
                        .replaceAll("[^a-z0-9]+", "_")
                        .replaceAll("^_+|_+$", "");
                if (!slug.isEmpty()) {
                    char first = slug.charAt(0);
                    String imdbUrl = "https://v3.sg.media-imdb.com/suggestion/" + first + "/" + slug + ".json";
                    HttpRequest req = HttpRequest.newBuilder(URI.create(imdbUrl))
                            .timeout(Duration.ofSeconds(8))
                            .header("User-Agent", "MediaVault/1.0")
                            .GET()
                            .build();
                    HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                    if (resp.statusCode() == 200) {
                        JsonNode root = objectMapper.readTree(resp.body());
                        JsonNode list = root.get("d");
                        int added = 0;
                        if (list != null && list.isArray()) {
                            for (JsonNode item : list) {
                                String qid = jsonText(item, "qid");
                                if (!"movie".equalsIgnoreCase(qid) && !"tvMovie".equalsIgnoreCase(qid)) continue;
                                String title = jsonText(item, "l");
                                if (title.isEmpty()) continue;
                                int y = jsonInt(item, "y");
                                Integer year = (y >= 1900 && y <= 2100) ? y : null;
                                JsonNode imgNode = item.get("i");
                                String art = imgNode != null ? jsonText(imgNode, "imageUrl") : "";
                                String stars = jsonText(item, "s");
                                String desc = stars.isEmpty() ? "" : "Starring: " + stars;
                                if (added == 0) {
                                    String wiki = fetchWikipediaSummary(title, year);
                                    if (!wiki.isEmpty()) {
                                        desc = stars.isEmpty() ? wiki : (wiki + "\n\nStarring: " + stars);
                                    }
                                }
                                Map<String, Object> entry = new LinkedHashMap<>();
                                entry.put("title", title);
                                entry.put("releaseYear", year);
                                entry.put("category", "Movies");
                                entry.put("description", desc);
                                entry.put("posterUrl", art);
                                entry.put("source", "IMDb");
                                results.add(entry);
                                if (++added >= 6) break;
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }

        if (!"movie".equalsIgnoreCase(type)) {
            try {
                String tvMazeUrl = "https://api.tvmaze.com/search/shows?q=" + encoded;
                HttpRequest req = HttpRequest.newBuilder(URI.create(tvMazeUrl))
                        .timeout(Duration.ofSeconds(8))
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    int count = 0;
                    if (root != null && root.isArray()) {
                        for (JsonNode row : root) {
                            JsonNode show = row.get("show");
                            if (show == null || show.isNull()) continue;
                            String title = jsonText(show, "name");
                            if (title.isEmpty()) continue;
                            Integer year = parseYear(jsonText(show, "premiered"));
                            JsonNode imageNode = show.get("image");
                            String poster = "";
                            if (imageNode != null && !imageNode.isNull()) {
                                poster = jsonText(imageNode, "original");
                                if (poster.isEmpty()) {
                                    poster = jsonText(imageNode, "medium");
                                }
                            }
                            String summary = jsonText(show, "summary")
                                    .replaceAll("<[^>]+>", " ")
                                    .replaceAll("\\s+", " ")
                                    .trim();
                            Map<String, Object> entry = new LinkedHashMap<>();
                            entry.put("title", title);
                            entry.put("releaseYear", year);
                            entry.put("category", "Series");
                            entry.put("description", summary);
                            entry.put("posterUrl", poster);
                            entry.put("source", "TVMaze");
                            results.add(entry);
                            if (++count >= 5) break;
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }

        return results;
    }

    public Optional<Map<String, Object>> findBestMatch(String query, String type, Integer expectedYear) {
        if (query == null || query.isBlank()) {
            return Optional.empty();
        }
        String normQuery = normalizeForMatch(query);
        if (normQuery.length() < 3
                || normQuery.contains("test")
                || normQuery.contains("sample")
                || "video".equals(normQuery)) {
            return Optional.empty();
        }

        List<Map<String, Object>> candidates = search(query, type);
        if (candidates.isEmpty()) {
            return Optional.empty();
        }

        Map<String, Object> best = null;
        int bestScore = -1;
        for (Map<String, Object> item : candidates) {
            String title = String.valueOf(item.getOrDefault("title", ""));
            String poster = String.valueOf(item.getOrDefault("posterUrl", ""));
            if (title.isBlank() || !poster.startsWith("https://")) continue;

            String normTitle = normalizeForMatch(title);
            if (!normTitle.equals(normQuery)
                    && !normTitle.contains(normQuery)
                    && !normQuery.contains(normTitle)) {
                continue;
            }

            int score = 0;
            if (normTitle.equals(normQuery)) score += 100;
            else score += 40;

            Object yrObj = item.get("releaseYear");
            if (expectedYear != null && yrObj instanceof Integer itemYear) {
                if (expectedYear.equals(itemYear)) score += 80;
                else if (Math.abs(expectedYear - itemYear) <= 1) score += 20;
            }
            if (!String.valueOf(item.getOrDefault("description", "")).isBlank()) {
                score += 10;
            }

            if (score > bestScore) {
                bestScore = score;
                best = item;
            }
        }

        return bestScore >= 40 ? Optional.ofNullable(best) : Optional.empty();
    }

    private String normalizeForMatch(String input) {
        return input.toLowerCase(Locale.ROOT)
                .replaceAll("[^a-z0-9]+", " ")
                .trim();
    }

    private String jsonText(JsonNode node, String field) {
        if (node == null || !node.has(field)) return "";
        JsonNode child = node.get(field);
        if (child == null || child.isNull() || child.isMissingNode()) return "";
        return child.isString() ? child.asString() : child.toString();
    }

    private int jsonInt(JsonNode node, String field) {
        if (node == null || !node.has(field)) return 0;
        JsonNode child = node.get(field);
        if (child == null || child.isNull() || child.isMissingNode()) return 0;
        return child.asInt(0);
    }

    private Integer parseYear(String dateStr) {
        if (dateStr == null || dateStr.length() < 4) return null;
        try {
            int y = Integer.parseInt(dateStr.substring(0, 4));
            return (y >= 1900 && y <= 2100) ? y : null;
        } catch (Exception e) {
            return null;
        }
    }

    private String fetchWikipediaSummary(String title, Integer year) {
        if (title == null || title.isBlank()) return "";
        List<String> candidates = new ArrayList<>();
        String base = title.trim().replace(' ', '_');
        if (year != null) {
            candidates.add(base + "_(" + year + "_film)");
        }
        candidates.add(base + "_(film)");
        candidates.add(base);
        for (String page : candidates) {
            try {
                String wikiUrl = "https://en.wikipedia.org/api/rest_v1/page/summary/"
                        + URLEncoder.encode(page, StandardCharsets.UTF_8).replace("+", "%20");
                HttpRequest req = HttpRequest.newBuilder(URI.create(wikiUrl))
                        .timeout(Duration.ofSeconds(4))
                        .header("User-Agent", "MediaVault/1.0")
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(resp.body());
                    String pageType = jsonText(root, "type");
                    if ("disambiguation".equalsIgnoreCase(pageType)) continue;
                    String extract = jsonText(root, "extract").trim();
                    if (!extract.isEmpty()) return extract;
                }
            } catch (Exception ignored) {
            }
        }
        return "";
    }
}
