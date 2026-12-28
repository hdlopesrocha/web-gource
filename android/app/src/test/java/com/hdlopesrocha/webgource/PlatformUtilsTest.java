package com.hdlopesrocha.webgource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

import org.junit.Test;

/** JVM unit tests for pure Android bridge/file-chooser/download policies. */
public class PlatformUtilsTest {
    @Test
    public void trustedOriginOnlyAllowsBundledHttpsHost() {
        assertTrue(PlatformUtils.isTrustedOrigin("https", "appassets.androidplatform.net"));
        assertFalse(PlatformUtils.isTrustedOrigin("http", "appassets.androidplatform.net"));
        assertFalse(PlatformUtils.isTrustedOrigin("https", "github.com"));
        assertFalse(PlatformUtils.isTrustedOrigin(null, null));
    }

    @Test
    public void hashedAssetsUseImmutableCachingAndShellRevalidates() {
        assertEquals(PlatformUtils.IMMUTABLE_CACHE_CONTROL,
                PlatformUtils.cacheControlForAsset("www/assets/index-Cvkzu3rW.js"));
        assertEquals(PlatformUtils.IMMUTABLE_CACHE_CONTROL,
                PlatformUtils.cacheControlForAsset("/assets/three-Cy9AKf9H.js"));
        assertEquals(PlatformUtils.REVALIDATE_CACHE_CONTROL,
                PlatformUtils.cacheControlForAsset("www/index.html"));
        assertEquals(PlatformUtils.REVALIDATE_CACHE_CONTROL,
                PlatformUtils.cacheControlForAsset("/index.html"));
        assertTrue(PlatformUtils.IMMUTABLE_CACHE_CONTROL.contains("max-age=31536000"));
        assertTrue(PlatformUtils.IMMUTABLE_CACHE_CONTROL.contains("immutable"));
        assertTrue(PlatformUtils.REVALIDATE_CACHE_CONTROL.contains("must-revalidate"));
        assertFalse(PlatformUtils.REVALIDATE_CACHE_CONTROL.contains("no-store"));
    }

    @Test
    public void etagsAreStableAndChangeWithContentVersionOrPath() {
        String etag = PlatformUtils.assetEtag("www/index.html", "10000:12345");
        assertTrue(etag.startsWith("\"") && etag.endsWith("\""));
        assertEquals(etag, PlatformUtils.assetEtag("/index.html", "10000:12345"));
        assertNotEquals(etag, PlatformUtils.assetEtag("www/index.html", "10001:12345"));
        assertNotEquals(etag, PlatformUtils.assetEtag("www/assets/index-Cvkzu3rW.js", "10000:12345"));
        assertEquals(etag, PlatformUtils.assetEtag("www/index.html", "10000:12345"));
    }

    @Test
    public void conditionalRequestsMatchStrongWeakAndWildcardEtags() {
        String etag = PlatformUtils.assetEtag("www/index.html", "10000:12345");
        assertTrue(PlatformUtils.matchesIfNoneMatch(etag, etag));
        assertTrue(PlatformUtils.matchesIfNoneMatch("\"other\", " + etag, etag));
        assertTrue(PlatformUtils.matchesIfNoneMatch("W/" + etag, etag));
        assertTrue(PlatformUtils.matchesIfNoneMatch("*", etag));
        assertFalse(PlatformUtils.matchesIfNoneMatch("\"other\"", etag));
        assertFalse(PlatformUtils.matchesIfNoneMatch(null, etag));
        assertFalse(PlatformUtils.matchesIfNoneMatch(etag, null));

        Map<String, String> headers = new HashMap<>();
        headers.put("If-None-Match", etag);
        assertTrue(PlatformUtils.isNotModified(headers, etag));
        assertFalse(PlatformUtils.isNotModified(headers, "\"other\""));
        assertFalse(PlatformUtils.isNotModified(Collections.singletonMap("Accept", "*/*"), etag));
        assertFalse(PlatformUtils.isNotModified(null, etag));
        assertFalse(PlatformUtils.isNotModified(headers, null));
    }

    @Test
    public void sanitizesDownloadNames() {
        assertEquals("song.mp3", PlatformUtils.sanitizeDownloadName("song.mp3"));
        assertEquals("a_b_c.mp4", PlatformUtils.sanitizeDownloadName("a/b\\c.mp4"));
        assertEquals("download.bin", PlatformUtils.sanitizeDownloadName(".."));
        assertEquals("download.bin", PlatformUtils.sanitizeDownloadName(null));
        assertEquals(140, PlatformUtils.sanitizeDownloadName("x".repeat(200)).length());
        assertEquals("ab", PlatformUtils.sanitizeDownloadName("\u0001a\nb\u007f"));
    }

    @Test
    public void sanitizesMimeTypes() {
        assertEquals("video/webm", PlatformUtils.sanitizeMime("video/webm"));
        assertEquals("application/octet-stream", PlatformUtils.sanitizeMime("video/webm;codecs=vp9"));
        assertEquals("application/octet-stream", PlatformUtils.sanitizeMime(""));
        assertEquals("application/octet-stream", PlatformUtils.sanitizeMime(null));
    }

    @Test
    public void mapsSurfaceRotationsToDegrees() {
        assertEquals(0, PlatformUtils.screenAngleDegrees(0));
        assertEquals(90, PlatformUtils.screenAngleDegrees(1));
        assertEquals(180, PlatformUtils.screenAngleDegrees(2));
        assertEquals(270, PlatformUtils.screenAngleDegrees(3));
        assertEquals(0, PlatformUtils.screenAngleDegrees(42));
    }

    @Test
    public void picksFileChooserMimeForMp3AndGenericInputs() {
        assertEquals("audio/*", PlatformUtils.fileChooserMime(new String[]{"audio/mpeg", "audio/mp3", ".mp3"}));
        assertEquals("audio/*", PlatformUtils.fileChooserMime(new String[]{".mp3"}));
        assertEquals("image/*", PlatformUtils.fileChooserMime(new String[]{"image/png"}));
        assertEquals("*/*", PlatformUtils.fileChooserMime(new String[]{"*/*"}));
        assertEquals("*/*", PlatformUtils.fileChooserMime(new String[]{"text/plain"}));
        assertEquals("*/*", PlatformUtils.fileChooserMime(null));
    }
}
