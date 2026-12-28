package com.hdlopesrocha.webgource;

import android.app.Activity;
import android.content.Context;
import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.os.SystemClock;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;

import com.google.ar.core.ArCoreApk;
import com.google.ar.core.Camera;
import com.google.ar.core.Config;
import com.google.ar.core.Coordinates2d;
import com.google.ar.core.Frame;
import com.google.ar.core.Plane;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingState;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;

/**
 * Optional native ARCore fallback for Android WebView (which has no WebXR).
 *
 * ARCore renders the live rear-camera preview into a TextureView placed behind
 * the transparent WebView, while the shared Three.js scene is overlaid by the
 * WebView using transparent clear alpha. Each ARCore frame sends its exact
 * view/projection matrices and estimated floor height to the web app, so the
 * repository plane stays fixed at its 3D position on the walking floor.
 */
final class NativeArController implements TextureView.SurfaceTextureListener {

    interface Listener {
        void onArStarted();
        void onArStopped();
        void onArError(String message);
        void onArPose(float[] viewMatrix, float[] projectionMatrix, float floorY, String tracking);
    }

    private static final String VERTEX_SHADER =
            "attribute vec4 a_Position;\n"
                    + "attribute vec2 a_TexCoord;\n"
                    + "varying vec2 v_TexCoord;\n"
                    + "void main() {\n"
                    + "  gl_Position = a_Position;\n"
                    + "  v_TexCoord = a_TexCoord;\n"
                    + "}\n";

    private static final String FRAGMENT_SHADER =
            "#extension GL_OES_EGL_image_external : require\n"
                    + "precision mediump float;\n"
                    + "varying vec2 v_TexCoord;\n"
                    + "uniform samplerExternalOES sTexture;\n"
                    + "void main() {\n"
                    + "  gl_FragColor = texture2D(sTexture, v_TexCoord);\n"
                    + "}\n";

    private final Activity activity;
    private final TextureView textureView;
    private final Listener listener;

    private Session session;
    private Thread renderThread;
    private volatile boolean running = false;
    private volatile boolean hasSetTextureName = false;
    private volatile int viewportWidth = 1;
    private volatile int viewportHeight = 1;

    private EGLDisplay eglDisplay = EGL14.EGL_NO_DISPLAY;
    private EGLContext eglContext = EGL14.EGL_NO_CONTEXT;
    private EGLSurface eglSurface = EGL14.EGL_NO_SURFACE;
    private Surface eglWindowSurface;
    private int program = 0;
    private int textureId = 0;
    private int aPosition = -1;
    private int aTexCoord = -1;
    private int uTexture = -1;

    private final FloatBuffer quadCoords = ByteBuffer
            .allocateDirect(8 * Float.SIZE)
            .order(ByteOrder.nativeOrder())
            .asFloatBuffer();
    private final FloatBuffer texCoords = ByteBuffer
            .allocateDirect(8 * Float.SIZE)
            .order(ByteOrder.nativeOrder())
            .asFloatBuffer();

    private float floorY = Float.NaN;
    private float initialCameraY = Float.NaN;
    private long lastFloorCheckNs = 0L;
    private long lastPoseSentNs = 0L;

    NativeArController(Activity activity, TextureView textureView, Listener listener) {
        this.activity = activity;
        this.textureView = textureView;
        this.listener = listener;
        this.textureView.setSurfaceTextureListener(this);
        quadCoords.put(new float[]{-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f});
        quadCoords.position(0);
        texCoords.put(new float[]{0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f});
        texCoords.position(0);
    }

    /** Start ARCore on the UI thread; returns starting or an error message. */
    String start() {
        if (session != null) return "starting";
        try {
            ArCoreApk apk = ArCoreApk.getInstance();
            ArCoreApk.Availability availability = apk.checkAvailability(activity);
            if (availability == ArCoreApk.Availability.UNSUPPORTED_DEVICE_NOT_CAPABLE
                    || availability == ArCoreApk.Availability.SUPPORTED_APK_TOO_OLD) {
                return "error:Google Play Services for AR is not supported on this device.";
            }
            if (availability == ArCoreApk.Availability.SUPPORTED_NOT_INSTALLED) {
                ArCoreApk.InstallStatus installStatus = apk.requestInstall(activity, true);
                if (installStatus == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                    return "error:Install Google Play Services for AR, then try AR again.";
                }
                if (installStatus != ArCoreApk.InstallStatus.INSTALLED) {
                    return "error:Google Play Services for AR is not installed.";
                }
            } else if (availability == ArCoreApk.Availability.UNKNOWN_ERROR) {
                return "error:Google Play Services for AR could not be verified.";
            }
            Session next = new Session(activity);
            Config config = new Config(next);
            config.setPlaneFindingMode(Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL);
            config.setUpdateMode(Config.UpdateMode.LATEST_CAMERA_IMAGE);
            config.setFocusMode(Config.FocusMode.AUTO);
            next.configure(config);
            next.resume();
            session = next;
            floorY = Float.NaN;
            initialCameraY = Float.NaN;
            lastFloorCheckNs = 0L;
            lastPoseSentNs = 0L;
            hasSetTextureName = false;
            textureView.setVisibility(View.VISIBLE);
            if (textureView.isAvailable()) {
                viewportWidth = Math.max(1, textureView.getWidth());
                viewportHeight = Math.max(1, textureView.getHeight());
                startRenderThread();
            }
            return "starting";
        } catch (Throwable error) {
            cleanupSession();
            textureView.setVisibility(View.GONE);
            String message = error.getMessage();
            return "error:" + (message == null || message.trim().isEmpty() ? "Could not start ARCore." : message);
        }
    }

    /** Stop ARCore, release the camera and hide the native preview. */
    void stop() {
        boolean hadSession = session != null || running;
        running = false;
        Thread thread = renderThread;
        renderThread = null;
        if (thread != null && thread != Thread.currentThread()) {
            try {
                thread.join(1500L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        cleanupSession();
        textureView.setVisibility(View.GONE);
        if (hadSession) listener.onArStopped();
    }

    void destroy() {
        running = false;
        Thread thread = renderThread;
        renderThread = null;
        if (thread != null && thread != Thread.currentThread()) {
            try {
                thread.join(1500L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        cleanupSession();
    }

    private void cleanupSession() {
        Session active = session;
        session = null;
        hasSetTextureName = false;
        if (active != null) {
            try {
                active.pause();
            } catch (Throwable ignored) {
                // session already closed
            }
            try {
                active.close();
            } catch (Throwable ignored) {
                // session already closed
            }
        }
    }

    private synchronized void startRenderThread() {
        if (running || session == null) return;
        running = true;
        renderThread = new Thread(this::renderLoop, "WebGource-NativeAR");
        renderThread.start();
    }

    private void renderLoop() {
        if (!initEgl()) {
            fail("Could not initialize the AR camera preview.");
            return;
        }
        try {
            initGl();
            int lastRotation = -1;
            int lastWidth = 0;
            int lastHeight = 0;
            boolean startedNotified = false;
            while (running && session != null) {
                int width = Math.max(1, viewportWidth);
                int height = Math.max(1, viewportHeight);
                int rotation = displayRotation();
                try {
                    if (rotation != lastRotation || width != lastWidth || height != lastHeight) {
                        session.setDisplayGeometry(rotation, width, height);
                        lastRotation = rotation;
                        lastWidth = width;
                        lastHeight = height;
                    }
                    if (!hasSetTextureName) {
                        session.setCameraTextureName(textureId);
                        hasSetTextureName = true;
                    }
                    Frame frame = session.update();
                    if (frame == null) {
                        SystemClock.sleep(16);
                        continue;
                    }
                    if (!startedNotified) {
                        startedNotified = true;
                        listener.onArStarted();
                    }
                    drawBackground(frame, width, height);
                    if (EGL14.eglSwapBuffers(eglDisplay, eglSurface)) {
                        publishPose(frame);
                    }
                } catch (Throwable error) {
                    if (running) {
                        String message = error.getMessage();
                        fail(message == null || message.trim().isEmpty()
                                ? "ARCore frame failed."
                                : message);
                    }
                    break;
                }
                SystemClock.sleep(15);
            }
        } catch (Throwable error) {
            if (running) {
                String message = error.getMessage();
                fail(message == null || message.trim().isEmpty()
                        ? "Could not render the AR camera preview."
                        : message);
            }
        } finally {
            cleanupGl();
        }
    }

    private void fail(final String message) {
        running = false;
        activity.runOnUiThread(() -> {
            cleanupSession();
            textureView.setVisibility(View.GONE);
            listener.onArError(message);
        });
    }

    private int displayRotation() {
        try {
            return activity.getWindowManager().getDefaultDisplay().getRotation();
        } catch (RuntimeException ignored) {
            return Surface.ROTATION_0;
        }
    }

    private void publishPose(Frame frame) {
        long now = System.nanoTime();
        if (now - lastPoseSentNs < 30_000_000L) return;
        lastPoseSentNs = now;
        Camera camera = frame.getCamera();
        if (camera.getTrackingState() == TrackingState.STOPPED) return;
        float[] viewMatrix = new float[16];
        float[] projectionMatrix = new float[16];
        camera.getViewMatrix(viewMatrix, 0);
        camera.getProjectionMatrix(projectionMatrix, 0, 0.05f, 500f);
        updateFloor(camera, now);
        listener.onArPose(viewMatrix, projectionMatrix, floorY, camera.getTrackingState().name());
    }

    private void updateFloor(Camera camera, long now) {
        float[] translation = camera.getPose().getTranslation();
        float cameraY = translation[1];
        if (Float.isNaN(initialCameraY)) initialCameraY = cameraY;
        if (now - lastFloorCheckNs > 200_000_000L) {
            lastFloorCheckNs = now;
            float best = Float.NaN;
            try {
                for (Plane plane : session.getAllTrackables(Plane.class)) {
                    if (plane.getTrackingState() != TrackingState.TRACKING) continue;
                    if (plane.getType() != Plane.Type.HORIZONTAL_UPWARD_FACING) continue;
                    if (plane.getSubsumedBy() != null) continue;
                    if (plane.getExtentX() * plane.getExtentZ() < 0.25f) continue;
                    float[] center = plane.getCenterPose().getTranslation();
                    float height = cameraY - center[1];
                    if (height < 0.35f || height > 2.8f) continue;
                    if (Float.isNaN(best) || center[1] < best) best = center[1];
                }
            } catch (Throwable ignored) {
                // keep the previous/default floor height
            }
            if (!Float.isNaN(best)) floorY = best;
        }
        if (Float.isNaN(floorY)) {
            floorY = (Float.isNaN(initialCameraY) ? 0f : initialCameraY) - 1.5f;
        }
    }

    private void drawBackground(Frame frame, int width, int height) {
        if (frame.hasDisplayGeometryChanged()) {
            quadCoords.position(0);
            texCoords.position(0);
            frame.transformCoordinates2d(
                    Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES,
                    quadCoords,
                    Coordinates2d.TEXTURE_NORMALIZED,
                    texCoords);
        }
        GLES20.glViewport(0, 0, width, height);
        GLES20.glDisable(GLES20.GL_DEPTH_TEST);
        GLES20.glDisable(GLES20.GL_BLEND);
        GLES20.glDisable(GLES20.GL_CULL_FACE);
        GLES20.glClearColor(0f, 0f, 0f, 1f);
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT | GLES20.GL_DEPTH_BUFFER_BIT);
        GLES20.glUseProgram(program);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId);
        GLES20.glUniform1i(uTexture, 0);
        quadCoords.position(0);
        texCoords.position(0);
        GLES20.glVertexAttribPointer(aPosition, 2, GLES20.GL_FLOAT, false, 0, quadCoords);
        GLES20.glVertexAttribPointer(aTexCoord, 2, GLES20.GL_FLOAT, false, 0, texCoords);
        GLES20.glEnableVertexAttribArray(aPosition);
        GLES20.glEnableVertexAttribArray(aTexCoord);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GLES20.glDisableVertexAttribArray(aPosition);
        GLES20.glDisableVertexAttribArray(aTexCoord);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, 0);
        GLES20.glUseProgram(0);
    }

    private boolean initEgl() {
        try {
            eglDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
            if (eglDisplay == EGL14.EGL_NO_DISPLAY) return false;
            int[] version = new int[2];
            if (!EGL14.eglInitialize(eglDisplay, version, 0, version, 1)) return false;
            int[] configAttribs = {
                    EGL14.EGL_RED_SIZE, 8,
                    EGL14.EGL_GREEN_SIZE, 8,
                    EGL14.EGL_BLUE_SIZE, 8,
                    EGL14.EGL_ALPHA_SIZE, 8,
                    EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                    EGL14.EGL_NONE,
            };
            EGLConfig[] configs = new EGLConfig[1];
            int[] numConfigs = new int[1];
            if (!EGL14.eglChooseConfig(eglDisplay, configAttribs, 0, configs, 0, 1, numConfigs, 0)
                    || numConfigs[0] == 0) {
                return false;
            }
            int[] contextAttribs = {EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE};
            eglContext = EGL14.eglCreateContext(
                    eglDisplay, configs[0], EGL14.EGL_NO_CONTEXT, contextAttribs, 0);
            if (eglContext == EGL14.EGL_NO_CONTEXT) return false;
            SurfaceTexture texture = textureView.getSurfaceTexture();
            if (texture == null) return false;
            eglWindowSurface = new Surface(texture);
            eglSurface = EGL14.eglCreateWindowSurface(
                    eglDisplay, configs[0], eglWindowSurface, new int[]{EGL14.EGL_NONE}, 0);
            if (eglSurface == EGL14.EGL_NO_SURFACE) return false;
            return EGL14.eglMakeCurrent(eglDisplay, eglSurface, eglSurface, eglContext);
        } catch (Throwable error) {
            return false;
        }
    }

    private void initGl() {
        program = createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
        if (program == 0) throw new IllegalStateException("AR background shader failed.");
        aPosition = GLES20.glGetAttribLocation(program, "a_Position");
        aTexCoord = GLES20.glGetAttribLocation(program, "a_TexCoord");
        uTexture = GLES20.glGetUniformLocation(program, "sTexture");
        int[] textures = new int[1];
        GLES20.glGenTextures(1, textures, 0);
        textureId = textures[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, 0);
    }

    private static int createProgram(String vertexSource, String fragmentSource) {
        int vertex = compileShader(GLES20.GL_VERTEX_SHADER, vertexSource);
        int fragment = compileShader(GLES20.GL_FRAGMENT_SHADER, fragmentSource);
        if (vertex == 0 || fragment == 0) return 0;
        int program = GLES20.glCreateProgram();
        GLES20.glAttachShader(program, vertex);
        GLES20.glAttachShader(program, fragment);
        GLES20.glLinkProgram(program);
        int[] linked = new int[1];
        GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, linked, 0);
        GLES20.glDeleteShader(vertex);
        GLES20.glDeleteShader(fragment);
        if (linked[0] == 0) {
            GLES20.glDeleteProgram(program);
            return 0;
        }
        return program;
    }

    private static int compileShader(int type, String source) {
        int shader = GLES20.glCreateShader(type);
        GLES20.glShaderSource(shader, source);
        GLES20.glCompileShader(shader);
        int[] compiled = new int[1];
        GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, compiled, 0);
        if (compiled[0] == 0) {
            GLES20.glDeleteShader(shader);
            return 0;
        }
        return shader;
    }

    private void cleanupGl() {
        try {
            if (program != 0) GLES20.glDeleteProgram(program);
            if (textureId != 0) GLES20.glDeleteTextures(1, new int[]{textureId}, 0);
        } catch (Throwable ignored) {
            // context may already be gone
        }
        program = 0;
        textureId = 0;
        try {
            if (eglDisplay != EGL14.EGL_NO_DISPLAY) {
                EGL14.eglMakeCurrent(eglDisplay, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE,
                        EGL14.EGL_NO_CONTEXT);
                if (eglSurface != EGL14.EGL_NO_SURFACE) {
                    EGL14.eglDestroySurface(eglDisplay, eglSurface);
                }
                if (eglContext != EGL14.EGL_NO_CONTEXT) {
                    EGL14.eglDestroyContext(eglDisplay, eglContext);
                }
                EGL14.eglTerminate(eglDisplay);
            }
        } catch (Throwable ignored) {
            // best effort teardown
        }
        eglDisplay = EGL14.EGL_NO_DISPLAY;
        eglContext = EGL14.EGL_NO_CONTEXT;
        eglSurface = EGL14.EGL_NO_SURFACE;
        if (eglWindowSurface != null) {
            try {
                eglWindowSurface.release();
            } catch (Throwable ignored) {
                // nothing to release
            }
            eglWindowSurface = null;
        }
    }

    @Override
    public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) {
        viewportWidth = Math.max(1, width);
        viewportHeight = Math.max(1, height);
        if (session != null && !running) startRenderThread();
    }

    @Override
    public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {
        viewportWidth = Math.max(1, width);
        viewportHeight = Math.max(1, height);
    }

    @Override
    public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
        return true;
    }

    @Override
    public void onSurfaceTextureUpdated(SurfaceTexture surface) {
        // rendered by our own GL thread
    }
}
