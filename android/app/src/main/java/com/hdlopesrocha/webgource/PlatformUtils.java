package com.hdlopesrocha.webgource;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.Map;

/** Pure-Java Android helper policies kept testable on the JVM (no Android classes). */
final class PlatformUtils {
    static final String APP_HOST = "appassets.androidplatform.net";
    /** Vite emits content-hashed files under /assets/, so they never change in place. */
    static final String IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
    /** The SPA shell keeps the same URL; revalidate it cheaply with ETag/304. */
    static final String REVALIDATE_CACHE_CONTROL = "public, max-age=0, must-revalidate";

    private PlatformUtils() {}

    static boolean isTrustedOrigin(String scheme, String host) {
        return "https".equals(scheme) && APP_HOST.equals(host);
    }

    /** Normalize "/x", "x" and "www/x" so cache policy depends on the served path only. */
    private static String normalizeAssetPath(String path) {
        if (path == null) return "";
        String result = path.trim();
        while (result.startsWith("/")) result = result.substring(1);
        if (result.startsWith("www/")) result = result.substring(4);
        return "/" + result;
    }

    /** Hashed assets can be cached for a year; HTML/shell replies must revalidate. */
    static String cacheControlForAsset(String assetPath) {
        String normalized = normalizeAssetPath(assetPath);
        if (normalized.startsWith("/assets/")) return IMMUTABLE_CACHE_CONTROL;
        return REVALIDATE_CACHE_CONTROL;
    }

    /**
     * Strong validator tied to the installed APK (versionCode + lastUpdateTime)
     * and asset path. It changes whenever an app update replaces the bundle.
     */
    static String assetEtag(String assetPath, String versionStamp) {
        String input = (versionStamp == null ? "" : versionStamp) + "|" + normalizeAssetPath(assetPath);
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256")
                    .digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder out = new StringBuilder(hash.length * 2 + 2);
            out.append('"');
            for (int i = 0; i < 8 && i < hash.length; i++) {
                int value = hash[i] & 0xff;
                if (value < 16) out.append('0');
                out.append(Integer.toHexString(value));
            }
            return out.append('"').toString();
        } catch (NoSuchAlgorithmException e) {
            return "\"" + Integer.toHexString(input.hashCode()) + "\"";
        }
    }

    /** RFC 7232 If-None-Match comparison (wildcard, strong and weak validators). */
    static boolean matchesIfNoneMatch(String header, String etag) {
        if (header == null || etag == null) return false;
        for (String raw : header.split(",")) {
            String token = raw.trim();
            if (token.isEmpty()) continue;
            if (token.equals("*") || token.equals(etag) || token.equals("W/" + etag)) return true;
        }
        return false;
    }

    /** True when a WebView conditional request can reuse its cached response. */
    static boolean isNotModified(Map<String, String> headers, String etag) {
        if (headers == null || etag == null) return false;
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase("if-none-match")) {
                return matchesIfNoneMatch(entry.getValue(), etag);
            }
        }
        return false;
    }

    static String sanitizeDownloadName(String raw) {
        if (raw == null) return "download.bin";
        String cleaned = raw.replaceAll("[\\u0000-\\u001f\\u007f]", "")
                .replaceAll("[\\\\/]+", "_")
                .trim();
        if (cleaned.isEmpty() || cleaned.equals(".") || cleaned.equals("..")) cleaned = "download.bin";
        if (cleaned.length() > 140) cleaned = cleaned.substring(0, 140);
        return cleaned;
    }

    static String sanitizeMime(String raw) {
        if (raw == null) return "application/octet-stream";
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || !trimmed.matches("^[A-Za-z0-9.+_-]+/[A-Za-z0-9.+_-]+$")) {
            return "application/octet-stream";
        }
        return trimmed;
    }

    /** Map Android Surface rotation constants (0..3) to display angle in degrees. */
    static int screenAngleDegrees(int surfaceRotation) {
        switch (surfaceRotation) {
            case 1: return 90;
            case 2: return 180;
            case 3: return 270;
            default: return 0;
        }
    }

    /**
     * Pick a DocumentsUI MIME filter for a WebView file input accept list.
     * MP3 inputs accepting audio/mpeg/audio/mp3/.mp3 map to audio/* so every
     * provider exposes MP3 files; unsupported/path-only entries fall back to *\/*.
     */
    static String fileChooserMime(String[] acceptTypes) {
        if (acceptTypes == null) return "*/*";
        boolean audio = false;
        boolean image = false;
        boolean any = false;
        for (String raw : acceptTypes) {
            if (raw == null) continue;
            String value = raw.trim().toLowerCase(Locale.ROOT);
            if (value.isEmpty()) continue;
            if (value.equals("*/*")) {
                any = true;
                continue;
            }
            if (value.startsWith("audio/") || value.equals(".mp3") || value.equals(".wav")
                    || value.equals(".ogg") || value.equals(".m4a")) {
                audio = true;
                continue;
            }
            if (value.startsWith("image/")) {
                image = true;
                continue;
            }
            String lower = value.toLowerCase(Locale.ROOT);
            if (lower.endsWith(".mp3") || lower.endsWith(".wav") || lower.endsWith(".ogg")
                    || lower.endsWith(".m4a")) {
                audio = true;
            } else if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                    || lower.endsWith(".webp") || lower.endsWith(".gif")) {
                image = true;
            }
        }
        if (any) return "*/*";
        if (audio) return "audio/*";
        if (image) return "image/*";
        return "*/*";
    }
}
