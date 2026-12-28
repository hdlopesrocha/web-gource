package com.hdlopesrocha.webgource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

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
