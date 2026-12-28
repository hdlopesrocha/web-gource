package com.hdlopesrocha.webgource;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Web Gource — native Android shell around the bundled Vue 3 / Three.js app.
 *
 * The complete web build is served from APK assets at
 * https://appassets.androidplatform.net (a secure origin, so WebGL, Web Audio,
 * IndexedDB/localStorage and getUserMedia work). Native code adds:
 *   • rotation-vector orientation streaming for the existing gyroscope head
 *     tracking (enabled only while the web app requests it);
 *   • runtime camera + microphone permissions for page AR passthrough and
 *     microphone audio-reactive music;
 *   • Android document picker for MP3 music uploads;
 *   • chunked native download bridge saving exported videos/recordings to the
 *     device Downloads collection (MediaStore on Android 10+, app-specific
 *     external Downloads on API 26–28);
 *   • clipboard bridge for token paste, immersive fullscreen toggle, hardware
 *     Back handling, external-link browser launch and branded loading screen.
 *
 * WebXR itself is not exposed by Android WebView; the web app detects that
 * honestly, while page AR, gyroscope head tracking, touch orbit/pan/zoom,
 * music, exports and the rest of the Gource experience remain available.
 */
public class MainActivity extends Activity implements SensorEventListener {

    private static final String APP_HOST = PlatformUtils.APP_HOST;
    private static final String START_URL = WebAssets.START_URL;
    private static final int REQ_MEDIA = 4202;
    private static final int REQ_FILE_CHOOSER = 4203;
    private static final int REQ_NATIVE_AR_CAMERA = 4204;
    private static final long ORIENTATION_MIN_INTERVAL_NS = 12_000_000L;

    private FrameLayout root;
    private TextureView arPreview;
    private WebView webView;
    private View loadingView;
    private NativeArController nativeAr;
    private boolean pendingNativeArStart = false;
    private volatile String latestNativeArPoseJs;
    private final Object nativeArPoseLock = new Object();
    private boolean nativeArPosePostScheduled = false;
    private final Runnable nativeArPoseSender = new Runnable() {
        @Override
        public void run() {
            String js;
            synchronized (nativeArPoseLock) {
                nativeArPosePostScheduled = false;
                js = latestNativeArPoseJs;
                latestNativeArPoseJs = null;
            }
            if (js == null || webView == null) return;
            webView.evaluateJavascript(js, null);
        }
    };
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean pageReady = false;
    private volatile boolean fullscreenHidden = true;

    private PermissionRequest pendingPermissionRequest;
    private ValueCallback<Uri[]> pendingFileCallback;

    private SensorManager sensorManager;
    private Sensor rotationSensor;
    private boolean sensorsRegistered = false;
    private long lastOrientationSentNs = 0L;
    private volatile boolean orientationEnabled = false;

    private final Object downloadLock = new Object();
    private OutputStream downloadStream;
    private Uri downloadMediaUri;
    private File downloadFile;
    private String downloadName = "";
    private boolean downloadActive = false;

    // ---------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#04060C"));
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        arPreview = new TextureView(this);
        arPreview.setVisibility(View.GONE);
        root.addView(arPreview, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        configureWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        nativeAr = new NativeArController(this, arPreview, new NativeArController.Listener() {
            @Override
            public void onArStarted() {
                sendNativeArEvent("started", "");
            }

            @Override
            public void onArStopped() {
                sendNativeArEvent("stopped", "");
            }

            @Override
            public void onArError(String message) {
                pendingNativeArStart = false;
                sendNativeArEvent("error", message == null ? "Native AR failed." : message);
            }

            @Override
            public void onArPose(float[] viewMatrix, float[] projectionMatrix, float floorY, String tracking) {
                queueNativeArPose(viewMatrix, projectionMatrix, floorY, tracking);
            }
        });

        loadingView = buildLoadingView();
        root.addView(loadingView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        applySystemBars();

        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
            if (rotationSensor == null) {
                rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR);
            }
        }

        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (debuggable) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        webView.loadUrl(START_URL);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
        if (orientationEnabled) registerOrientationIfNeeded();
        applySystemBars();
    }

    @Override
    protected void onPause() {
        unregisterOrientation();
        // Keep a pending permission/install flow alive: some devices pause the
        // activity while the system permission dialog is shown.
        if (!pendingNativeArStart && nativeAr != null) nativeAr.stop();
        if (webView != null) {
            webView.onPause();
            webView.pauseTimers();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        unregisterOrientation();
        if (nativeAr != null) nativeAr.destroy();
        abortNativeDownload();
        if (pendingPermissionRequest != null) {
            try {
                pendingPermissionRequest.deny();
            } catch (RuntimeException ignored) {
                // WebView may already be gone.
            }
            pendingPermissionRequest = null;
        }
        if (pendingFileCallback != null) {
            try {
                pendingFileCallback.onReceiveValue(null);
            } catch (RuntimeException ignored) {
                // ignore
            }
            pendingFileCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("WebGourceAndroid");
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applySystemBars();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySystemBars();
        mainHandler.postDelayed(() -> {
            applySystemBars();
            if (webView != null) {
                webView.evaluateJavascript("window.dispatchEvent(new Event('resize'));", null);
            }
        }, 160);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{return !!(window.__webGourceHandleBack&&window.__webGourceHandleBack())}catch(e){return false}})()",
                value -> {
                    if (!isJsTrue(value)) finish();
                });
    }

    private static boolean isJsTrue(String value) {
        return "true".equals(value) || "\"true\"".equals(value);
    }

    // ---------------------------------------------------------------------
    // WebView setup + loading screen
    // ---------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private void configureWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Respect HTTP cache headers: immutable hashed assets are reused across launches,
        // while the HTML shell revalidates with ETag/304 instead of re-downloading.
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        String ua = s.getUserAgentString();
        if (ua != null && !ua.contains("WebGourceAndroid")) {
            s.setUserAgentString(ua + " WebGourceAndroid/1.0");
        }

        webView.setBackgroundColor(Color.TRANSPARENT);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setWebViewClient(new LocalAssetClient());
        webView.setWebChromeClient(new WebGourceChromeClient());
        webView.addJavascriptInterface(new Bridge(), "WebGourceAndroid");
        webView.setDownloadListener(new WebGourceDownloadListener());
    }

    private View buildLoadingView() {
        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(Color.parseColor("#04060C"));

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextColor(Color.parseColor("#E8EEFC"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setLetterSpacing(0.06f);
        title.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("G I T   H I S T O R Y   I N   3 D");
        subtitle.setTextColor(Color.parseColor("#5EC8FF"));
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        subtitle.setLetterSpacing(0.18f);
        subtitle.setTypeface(Typeface.MONOSPACE);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(12);
        box.addView(subtitle, subLp);

        overlay.addView(box, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        return overlay;
    }

    private void hideLoading() {
        if (loadingView == null) return;
        final View v = loadingView;
        loadingView = null;
        v.animate()
                .alpha(0f)
                .setDuration(280)
                .withEndAction(() -> {
                    if (root != null) root.removeView(v);
                })
                .start();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    // ---------------------------------------------------------------------
    // Immersive fullscreen
    // ---------------------------------------------------------------------

    private void setFullscreenInternal(boolean enabled) {
        fullscreenHidden = enabled;
        applySystemBars();
    }

    @SuppressWarnings("deprecation")
    private void applySystemBars() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (fullscreenHidden) {
                    controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                } else {
                    controller.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                }
            }
        } else if (fullscreenHidden) {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            window.getDecorView().setSystemUiVisibility(flags);
        } else {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
    }

    // ---------------------------------------------------------------------
    // Rotation-vector orientation bridge
    // ---------------------------------------------------------------------

    private void setOrientationEnabledInternal(boolean enabled) {
        orientationEnabled = enabled;
        if (enabled) {
            if (pageReady) registerOrientationIfNeeded();
        } else {
            unregisterOrientation();
        }
    }

    private void registerOrientationIfNeeded() {
        if (sensorsRegistered || !orientationEnabled || sensorManager == null || rotationSensor == null) {
            return;
        }
        sensorsRegistered = sensorManager.registerListener(
                this, rotationSensor, SensorManager.SENSOR_DELAY_GAME);
    }

    private void unregisterOrientation() {
        if (sensorsRegistered && sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        sensorsRegistered = false;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() != Sensor.TYPE_ROTATION_VECTOR
                && event.sensor.getType() != Sensor.TYPE_GAME_ROTATION_VECTOR) {
            return;
        }
        if (!pageReady || webView == null || !orientationEnabled) return;
        long now = System.nanoTime();
        if (now - lastOrientationSentNs < ORIENTATION_MIN_INTERVAL_NS) return;
        lastOrientationSentNs = now;

        float[] q = new float[4];
        try {
            SensorManager.getQuaternionFromVector(q, event.values);
        } catch (RuntimeException ignored) {
            return;
        }
        final float x = q[1];
        final float y = q[2];
        final float z = q[3];
        final float w = q[0];
        if (Float.isNaN(x) || Float.isNaN(y) || Float.isNaN(z) || Float.isNaN(w)) return;
        final int angle = displayRotationDegrees();
        final String js = "window.__webGourceNativeOrientation&&window.__webGourceNativeOrientation("
                + x + "," + y + "," + z + "," + w + "," + angle + ")";
        webView.post(() -> {
            WebView view = webView;
            if (view != null) view.evaluateJavascript(js, null);
        });
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // Accuracy changes need no UI; head-tracking calibration is handled in the web app.
    }

    @SuppressWarnings("deprecation")
    private int displayRotationDegrees() {
        try {
            int rotation = getWindowManager().getDefaultDisplay().getRotation();
            return PlatformUtils.screenAngleDegrees(rotation);
        } catch (RuntimeException ignored) {
            return 0;
        }
    }

    // ---------------------------------------------------------------------
    // Permissions (camera for page AR, microphone for audio-reactive music)
    // ---------------------------------------------------------------------

    private boolean hasPermission(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean isTrustedOrigin(Uri origin) {
        return origin != null && PlatformUtils.isTrustedOrigin(origin.getScheme(), origin.getHost());
    }

    private static List<String> mediaResources(PermissionRequest request) {
        List<String> out = new ArrayList<>();
        String[] resources = request.getResources();
        if (resources == null) return out;
        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)
                    || PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                out.add(resource);
            }
        }
        return out;
    }

    private List<String> missingMediaPermissionsFor(PermissionRequest request) {
        List<String> missing = new ArrayList<>();
        String[] resources = request.getResources();
        if (resources == null) return missing;
        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                if (!hasPermission(Manifest.permission.CAMERA) && !missing.contains(Manifest.permission.CAMERA)) {
                    missing.add(Manifest.permission.CAMERA);
                }
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                if (!hasPermission(Manifest.permission.RECORD_AUDIO) && !missing.contains(Manifest.permission.RECORD_AUDIO)) {
                    missing.add(Manifest.permission.RECORD_AUDIO);
                }
            }
        }
        return missing;
    }

    private void grantAllowedMediaResources(PermissionRequest request) {
        List<String> allowed = new ArrayList<>();
        for (String resource : mediaResources(request)) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)
                    && hasPermission(Manifest.permission.CAMERA)) {
                allowed.add(resource);
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)
                    && hasPermission(Manifest.permission.RECORD_AUDIO)) {
                allowed.add(resource);
            }
        }
        if (allowed.isEmpty()) {
            request.deny();
            return;
        }
        try {
            request.grant(allowed.toArray(new String[0]));
        } catch (RuntimeException ignored) {
            // WebView may have cancelled the request while the permission dialog was open.
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NATIVE_AR_CAMERA) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingNativeArStart) {
                pendingNativeArStart = false;
                if (granted) requestNativeArStart();
                else sendNativeArEvent("error", "Camera permission is required for AR.");
            }
            return;
        }
        if (requestCode != REQ_MEDIA) return;
        PermissionRequest request = pendingPermissionRequest;
        pendingPermissionRequest = null;
        if (request == null) return;
        if (missingMediaPermissionsFor(request).isEmpty()) grantAllowedMediaResources(request);
        else request.deny();
    }

    private final class WebGourceChromeClient extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            if (!isTrustedOrigin(request.getOrigin()) || mediaResources(request).isEmpty()) {
                request.deny();
                return;
            }
            List<String> missing = missingMediaPermissionsFor(request);
            if (missing.isEmpty()) {
                grantAllowedMediaResources(request);
                return;
            }
            if (pendingPermissionRequest != null) {
                try {
                    pendingPermissionRequest.deny();
                } catch (RuntimeException ignored) {
                    // replaced by newer request
                }
            }
            pendingPermissionRequest = request;
            requestPermissions(missing.toArray(new String[0]), REQ_MEDIA);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingPermissionRequest == request) pendingPermissionRequest = null;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                         FileChooserParams fileChooserParams) {
            if (pendingFileCallback != null) {
                try {
                    pendingFileCallback.onReceiveValue(null);
                } catch (RuntimeException ignored) {
                    // ignore
                }
                pendingFileCallback = null;
            }
            pendingFileCallback = filePathCallback;

            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            String[] accept = fileChooserParams != null ? fileChooserParams.getAcceptTypes() : null;
            intent.setType(PlatformUtils.fileChooserMime(accept));
            if (fileChooserParams != null
                    && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            try {
                startActivityForResult(Intent.createChooser(intent, "Choose file"), REQ_FILE_CHOOSER);
                return true;
            } catch (RuntimeException err) {
                pendingFileCallback = null;
                try {
                    filePathCallback.onReceiveValue(null);
                } catch (RuntimeException ignored) {
                    // ignore
                }
                return false;
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> callback = pendingFileCallback;
            pendingFileCallback = null;
            if (callback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    List<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < clip.getItemCount() && uris.size() < 32; i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null) uris.add(uri);
                    }
                    if (!uris.isEmpty()) results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            callback.onReceiveValue(results);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ---------------------------------------------------------------------
    // Downloads: DownloadManager fallback + native chunked JS bridge
    // ---------------------------------------------------------------------

    private final class WebGourceDownloadListener implements DownloadListener {
        @Override
        public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                    String mimetype, long contentLength) {
            if (url == null) return;
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            if ("blob".equals(scheme) || "data".equals(scheme)) {
                // Blob/data downloads are streamed through window.WebGourceAndroid by the web app.
                return;
            }
            if ("http".equals(scheme) || "https".equals(scheme)) {
                try {
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    DownloadManager.Request request = new DownloadManager.Request(uri);
                    request.setTitle(filename);
                    request.setDescription("Downloading with Web Gource");
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                    DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (manager != null) {
                        manager.enqueue(request);
                        Toast.makeText(MainActivity.this, "Download started", Toast.LENGTH_SHORT).show();
                        return;
                    }
                } catch (RuntimeException ignored) {
                    // fall back to the system browser below
                }
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (RuntimeException ignored) {
                // ignore
            }
        }
    }

    private boolean beginNativeDownload(String filename, String mime) {
        synchronized (downloadLock) {
            abortLocked();
            String safeName = PlatformUtils.sanitizeDownloadName(filename);
            String safeMime = PlatformUtils.sanitizeMime(mime);
            downloadName = safeName;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    OutputStream out = resolver.openOutputStream(uri);
                    if (out == null) {
                        resolver.delete(uri, null, null);
                        return false;
                    }
                    downloadStream = out;
                    downloadMediaUri = uri;
                    downloadFile = null;
                    downloadActive = true;
                    return true;
                }
                File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (base == null) base = new File(getFilesDir(), "downloads");
                if (!base.exists() && !base.mkdirs()) return false;
                File file = uniqueFile(base, safeName);
                downloadFile = file;
                downloadName = file.getName();
                downloadMediaUri = null;
                downloadStream = new FileOutputStream(file);
                downloadActive = true;
                return true;
            } catch (Exception e) {
                abortLocked();
                return false;
            }
        }
    }

    private static File uniqueFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 500; i++) {
            candidate = new File(dir, stem + "-" + i + ext);
            if (!candidate.exists()) return candidate;
        }
        return new File(dir, stem + "-" + System.currentTimeMillis() + ext);
    }

    private boolean appendNativeDownload(String base64) {
        synchronized (downloadLock) {
            if (!downloadActive || downloadStream == null || base64 == null) return false;
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                downloadStream.write(bytes);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    private String finishNativeDownload() {
        synchronized (downloadLock) {
            if (!downloadActive || downloadStream == null) {
                return "{\"ok\":false,\"error\":\"no active download\"}";
            }
            String name = downloadName;
            String uriString = "";
            try {
                downloadStream.flush();
                downloadStream.close();
                downloadStream = null;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && downloadMediaUri != null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    getContentResolver().update(downloadMediaUri, values, null, null);
                    uriString = downloadMediaUri.toString();
                } else if (downloadFile != null) {
                    uriString = Uri.fromFile(downloadFile).toString();
                }
                downloadActive = false;
                downloadMediaUri = null;
                downloadFile = null;
                final String toastText = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? "Saved to Downloads: " + name
                        : "Saved to app Downloads: " + name;
                runOnUiThread(() -> Toast.makeText(MainActivity.this, toastText, Toast.LENGTH_LONG).show());
                JSONObject json = new JSONObject();
                json.put("ok", true);
                json.put("name", name);
                json.put("uri", uriString);
                return json.toString();
            } catch (Exception e) {
                abortLocked();
                try {
                    JSONObject json = new JSONObject();
                    json.put("ok", false);
                    json.put("error", e.getMessage() != null ? e.getMessage() : "write failed");
                    return json.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"write failed\"}";
                }
            }
        }
    }

    private void abortNativeDownload() {
        synchronized (downloadLock) {
            abortLocked();
        }
    }

    private void abortLocked() {
        if (downloadStream != null) {
            try {
                downloadStream.close();
            } catch (IOException ignored) {
                // ignore
            }
            downloadStream = null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && downloadMediaUri != null) {
            try {
                getContentResolver().delete(downloadMediaUri, null, null);
            } catch (RuntimeException ignored) {
                // ignore
            }
        }
        if (downloadFile != null) {
            //noinspection ResultOfMethodCallIgnored
            downloadFile.delete();
        }
        downloadMediaUri = null;
        downloadFile = null;
        downloadActive = false;
    }

    // ---------------------------------------------------------------------
    // Native ARCore fallback (Android WebView has no WebXR)
    // ---------------------------------------------------------------------

    private void sendNativeArEvent(final String state, final String message) {
        final String js = "window.__webGourceNativeArEvent&&window.__webGourceNativeArEvent("
                + JSONObject.quote(state) + "," + JSONObject.quote(message == null ? "" : message) + ")";
        mainHandler.post(() -> {
            WebView view = webView;
            if (view != null) view.evaluateJavascript(js, null);
        });
    }

    private void queueNativeArPose(float[] viewMatrix, float[] projectionMatrix, float floorY, String tracking) {
        StringBuilder sb = new StringBuilder(900);
        sb.append("window.__webGourceNativeArPose&&window.__webGourceNativeArPose(");
        appendMatrixArray(sb, viewMatrix);
        sb.append(',');
        appendMatrixArray(sb, projectionMatrix);
        sb.append(',').append(floorY).append(",\"")
                .append(tracking == null ? "TRACKING" : tracking).append("\")");
        synchronized (nativeArPoseLock) {
            latestNativeArPoseJs = sb.toString();
            if (!nativeArPosePostScheduled) {
                nativeArPosePostScheduled = true;
                mainHandler.post(nativeArPoseSender);
            }
        }
    }

    private static void appendMatrixArray(StringBuilder sb, float[] values) {
        sb.append('[');
        for (int i = 0; i < 16; i++) {
            if (i > 0) sb.append(',');
            sb.append(values[i]);
        }
        sb.append(']');
    }

    private void requestNativeArStart() {
        if (nativeAr == null) return;
        if (!hasCameraFeature()) {
            sendNativeArEvent("error", "This device has no camera.");
            return;
        }
        if (!hasPermission(Manifest.permission.CAMERA)) {
            pendingNativeArStart = true;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_NATIVE_AR_CAMERA);
            return;
        }
        String result = nativeAr.start();
        if (result != null && result.startsWith("error:")) {
            sendNativeArEvent("error", result.substring(6));
        }
    }

    private boolean hasCameraFeature() {
        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
    }

    // ---------------------------------------------------------------------
    // JS bridge (window.WebGourceAndroid)
    // ---------------------------------------------------------------------

    private final class Bridge {
        @JavascriptInterface
        public boolean isNativeArSupported() {
            return hasCameraFeature();
        }

        @JavascriptInterface
        public String startNativeAr() {
            if (!hasCameraFeature()) return "error:This device has no camera.";
            final boolean hasPermission = hasPermission(Manifest.permission.CAMERA);
            runOnUiThread(() -> {
                if (hasPermission) {
                    requestNativeArStart();
                } else {
                    pendingNativeArStart = true;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_NATIVE_AR_CAMERA);
                }
            });
            return hasPermission ? "starting" : "permission";
        }

        @JavascriptInterface
        public void stopNativeAr() {
            pendingNativeArStart = false;
            runOnUiThread(() -> {
                if (nativeAr != null) nativeAr.stop();
            });
        }

        @JavascriptInterface
        public void setOrientationEnabled(final boolean enabled) {
            runOnUiThread(() -> setOrientationEnabledInternal(enabled));
        }

        @JavascriptInterface
        public boolean setFullscreen(final boolean enabled) {
            runOnUiThread(() -> setFullscreenInternal(enabled));
            return enabled;
        }

        @JavascriptInterface
        public boolean isFullscreen() {
            return fullscreenHidden;
        }

        @JavascriptInterface
        public void setImmersive(final boolean enabled) {
            runOnUiThread(() -> setFullscreenInternal(enabled));
        }

        @JavascriptInterface
        public String readClipboard() {
            try {
                ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (manager == null || !manager.hasPrimaryClip()) return "";
                ClipData clip = manager.getPrimaryClip();
                if (clip == null || clip.getItemCount() == 0) return "";
                CharSequence text = clip.getItemAt(0).coerceToText(MainActivity.this);
                return text != null ? text.toString() : "";
            } catch (RuntimeException ignored) {
                return "";
            }
        }

        @JavascriptInterface
        public void showToast(final String message) {
            if (message == null) return;
            final String text = message.length() > 200 ? message.substring(0, 200) : message;
            runOnUiThread(() -> Toast.makeText(MainActivity.this, text, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public void haptic() {
            runOnUiThread(() -> {
                try {
                    android.os.Vibrator vibrator = (android.os.Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                    if (vibrator != null && vibrator.hasVibrator()) {
                        vibrator.vibrate(android.os.VibrationEffect.createOneShot(16, 140));
                    }
                } catch (RuntimeException ignored) {
                    // haptic is a nicety
                }
            });
        }

        @JavascriptInterface
        public boolean beginDownload(String filename, String mime) {
            return beginNativeDownload(filename, mime);
        }

        @JavascriptInterface
        public boolean appendDownloadChunk(String base64) {
            return appendNativeDownload(base64);
        }

        @JavascriptInterface
        public String finishDownload() {
            return finishNativeDownload();
        }

        @JavascriptInterface
        public void abortDownload() {
            abortNativeDownload();
        }

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                JSONObject info = new JSONObject();
                info.put("platform", "android");
                info.put("model", Build.MODEL);
                info.put("manufacturer", Build.MANUFACTURER);
                info.put("sdkInt", Build.VERSION.SDK_INT);
                String version = "1.0.0";
                try {
                    version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                } catch (Exception ignored) {
                    // keep fallback
                }
                info.put("appVersion", version);
                info.put("orientationSensor", rotationSensor != null);
                PackageManager pm = getPackageManager();
                info.put("camera", pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY));
                info.put("microphone", pm.hasSystemFeature(PackageManager.FEATURE_MICROPHONE));
                info.put("webxr", false);
                info.put("pageAr", true);
                info.put("nativeBridge", "WebGourceAndroid");
                return info.toString();
            } catch (Exception e) {
                return "{\"platform\":\"android\",\"nativeBridge\":\"WebGourceAndroid\"}";
            }
        }
    }

    // ---------------------------------------------------------------------
    // Asset hosting, navigation and page lifecycle
    // ---------------------------------------------------------------------

    private final class LocalAssetClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !PlatformUtils.isTrustedOrigin(uri.getScheme(), uri.getHost())) {
                return null;
            }
            return WebAssets.serve(MainActivity.this, uri.getPath(), request.getRequestHeaders());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handleNavigation(request.getUrl());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return handleNavigation(Uri.parse(url));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = true;
            hideLoading();
            if (orientationEnabled) registerOrientationIfNeeded();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && !pageReady) {
                hideLoading();
                Toast.makeText(MainActivity.this, "Could not load Web Gource", Toast.LENGTH_LONG).show();
            }
        }
    }

    private boolean handleNavigation(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null) return false;
        if ("https".equals(scheme) && APP_HOST.equals(host)) return false;
        if ("about".equals(scheme) || "data".equals(scheme) || "blob".equals(scheme)
                || "javascript".equals(scheme)) {
            return false;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (RuntimeException ignored) {
            // No browser/app handles this URL — keep the current page.
        }
        return true;
    }
}
