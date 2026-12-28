package com.hdlopesrocha.webgource;

import android.content.Context;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Serves the bundled web app (assets/www) at the secure appassets.androidplatform.net origin. */
final class WebAssets {
    static final String START_URL = "https://" + PlatformUtils.APP_HOST + "/index.html";

    private WebAssets() {}

    static WebResourceResponse serve(Context context, String rawPath) {
        String path = rawPath == null || rawPath.isEmpty() ? "/" : rawPath;
        if (path.equals("/")) path = "/index.html";
        String lower = path.toLowerCase(Locale.ROOT);
        if (path.contains("..") || lower.endsWith(".apk")) {
            return simpleResponse(404, "Not Found", "text/plain",
                    "Not found".getBytes(StandardCharsets.UTF_8));
        }
        String assetPath = "www" + (path.startsWith("/") ? path : "/" + path);
        try {
            InputStream stream = context.getAssets().open(assetPath);
            String mime = guessMime(assetPath);
            String encoding = isTextMime(mime) ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException e) {
            if (!path.contains(".")) {
                try {
                    InputStream stream = context.getAssets().open("www/index.html");
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-cache");
                    headers.put("X-Content-Type-Options", "nosniff");
                    return new WebResourceResponse("text/html", "utf-8", 200, "OK", headers, stream);
                } catch (IOException ignored) {
                    // fall through to 404
                }
            }
            return simpleResponse(404, "Not Found", "text/plain",
                    "Not found".getBytes(StandardCharsets.UTF_8));
        }
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/") || mime.equals("application/javascript")
                || mime.equals("application/json") || mime.equals("image/svg+xml")
                || mime.equals("application/manifest+json");
    }

    private static String guessMime(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json") || lower.endsWith(".map")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".xml")) return "application/xml";
        return "application/octet-stream";
    }

    private static WebResourceResponse simpleResponse(int status, String reason, String mime, byte[] body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(mime, "utf-8", status, reason, headers, new ByteArrayInputStream(body));
    }
}
