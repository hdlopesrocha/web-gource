package com.hdlopesrocha.webgource;

import java.util.Locale;

/** Pure-Java Android helper policies kept testable on the JVM (no Android classes). */
final class PlatformUtils {
    static final String APP_HOST = "appassets.androidplatform.net";

    private PlatformUtils() {}

    static boolean isTrustedOrigin(String scheme, String host) {
        return "https".equals(scheme) && APP_HOST.equals(host);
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
