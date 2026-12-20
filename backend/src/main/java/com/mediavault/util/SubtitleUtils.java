package com.mediavault.util;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

public final class SubtitleUtils {

    private static final Pattern SRT_TIMESTAMP = Pattern.compile("(\\d{2}:\\d{2}:\\d{2}),(\\d{3})");
    private static final Pattern LEADING_INDEX = Pattern.compile("^\\d+[_.\\-\\s]+");

    private static final Map<String, String> LANGUAGE_ALIASES = Map.ofEntries(
            Map.entry("en", "en"),
            Map.entry("eng", "en"),
            Map.entry("english", "en"),
            Map.entry("es", "es"),
            Map.entry("spa", "es"),
            Map.entry("spanish", "es"),
            Map.entry("fr", "fr"),
            Map.entry("fre", "fr"),
            Map.entry("fra", "fr"),
            Map.entry("french", "fr"),
            Map.entry("de", "de"),
            Map.entry("ger", "de"),
            Map.entry("deu", "de"),
            Map.entry("german", "de"),
            Map.entry("it", "it"),
            Map.entry("ita", "it"),
            Map.entry("italian", "it"),
            Map.entry("pt", "pt"),
            Map.entry("por", "pt"),
            Map.entry("portuguese", "pt"),
            Map.entry("ja", "ja"),
            Map.entry("jpn", "ja"),
            Map.entry("japanese", "ja"),
            Map.entry("ko", "ko"),
            Map.entry("kor", "ko"),
            Map.entry("korean", "ko"),
            Map.entry("zh", "zh"),
            Map.entry("chi", "zh"),
            Map.entry("zho", "zh"),
            Map.entry("chinese", "zh"),
            Map.entry("hi", "hi"),
            Map.entry("hin", "hi"),
            Map.entry("hindi", "hi"),
            Map.entry("ar", "ar"),
            Map.entry("ara", "ar"),
            Map.entry("arabic", "ar"),
            Map.entry("ru", "ru"),
            Map.entry("rus", "ru"),
            Map.entry("russian", "ru"),
            Map.entry("nl", "nl"),
            Map.entry("nld", "nl"),
            Map.entry("dut", "nl"),
            Map.entry("dutch", "nl"),
            Map.entry("sv", "sv"),
            Map.entry("swe", "sv"),
            Map.entry("swedish", "sv"),
            Map.entry("tr", "tr"),
            Map.entry("tur", "tr"),
            Map.entry("turkish", "tr"),
            Map.entry("pl", "pl"),
            Map.entry("pol", "pl"),
            Map.entry("polish", "pl")
    );

    private SubtitleUtils() {
    }

    public static byte[] convertToVttBytes(byte[] rawBytes) {
        String text = new String(rawBytes, StandardCharsets.UTF_8)
                .replace("\uFEFF", "")
                .replace("\r\n", "\n")
                .replace("\r", "\n");
        if (text.trim().startsWith("WEBVTT")) {
            return text.getBytes(StandardCharsets.UTF_8);
        }
        String converted = "WEBVTT\n\n" + SRT_TIMESTAMP.matcher(text).replaceAll("$1.$2");
        return converted.getBytes(StandardCharsets.UTF_8);
    }

    public static String inferLanguageCode(String rawTag) {
        if (rawTag == null || rawTag.isBlank()) {
            return "und";
        }
        String cleaned = LEADING_INDEX.matcher(rawTag.trim()).replaceFirst("");
        String[] tokens = cleaned.toLowerCase(Locale.ROOT).split("[._\\-\\s]+");
        for (String token : tokens) {
            String mapped = LANGUAGE_ALIASES.get(token);
            if (mapped != null) {
                return mapped;
            }
        }
        return "und";
    }

    public static String formatLabel(String suffix, String languageCode) {
        String cleaned = suffix == null ? "" : LEADING_INDEX.matcher(suffix.trim()).replaceFirst("");
        cleaned = cleaned.replaceAll("[._]+", " ").replaceAll("\\s+", " ").trim();
        if (cleaned.isEmpty()) {
            return switch (languageCode) {
                case "en" -> "English";
                case "es" -> "Spanish";
                case "fr" -> "French";
                case "de" -> "German";
                case "it" -> "Italian";
                case "pt" -> "Portuguese";
                case "ja" -> "Japanese";
                case "ko" -> "Korean";
                case "zh" -> "Chinese";
                case "hi" -> "Hindi";
                case "ar" -> "Arabic";
                case "ru" -> "Russian";
                case "nl" -> "Dutch";
                case "sv" -> "Swedish";
                case "tr" -> "Turkish";
                case "pl" -> "Polish";
                default -> "Subtitles";
            };
        }
        StringBuilder sb = new StringBuilder();
        for (String part : cleaned.split(" ")) {
            if (part.isEmpty()) continue;
            if (!sb.isEmpty()) sb.append(' ');
            String lower = part.toLowerCase(Locale.ROOT);
            if ("sdh".equals(lower) || "cc".equals(lower) || "hi".equals(lower)) {
                sb.append(part.toUpperCase(Locale.ROOT));
            } else if ("eng".equals(lower) || "en".equals(lower)) {
                sb.append("English");
            } else {
                sb.append(Character.toUpperCase(lower.charAt(0))).append(lower.substring(1));
            }
        }
        return sb.isEmpty() ? "Subtitles" : sb.toString();
    }
}
