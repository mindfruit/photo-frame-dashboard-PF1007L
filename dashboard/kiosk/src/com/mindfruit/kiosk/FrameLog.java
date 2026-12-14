package com.mindfruit.kiosk;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Debug;
import android.os.Process;
import android.util.Log;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileReader;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Diagnostics for a frame that dies: POSTs app_start / crash / trim / mem events to <dashboard origin>/api/frame-log
 * (same server log as the page's boot / error / hb). On Android 6 the WebView renderer runs in our process, so an
 * out-of-memory kill takes the whole app down with no callback: the "running" marker (last lifecycle state) left
 * behind is how the next start knows. Events that can't be sent wait in a small file and go out with the next one.
 */
final class FrameLog {
  static final String TAG = "HomeHQ";
  private static final long QUEUE_MAX = 256 * 1024;
  private final Context ctx;
  private final File queue, marker;
  private final ExecutorService io = Executors.newSingleThreadExecutor();
  private volatile String origin, device;

  FrameLog(Context c) {
    ctx = c.getApplicationContext();
    queue = new File(ctx.getFilesDir(), "framelog-queue.jsonl");
    marker = new File(ctx.getFilesDir(), "framelog-running");
  }

  void target(String origin, String device) { this.origin = origin; this.device = device; }

  /** An uncaught exception is written to the queue file (no network while dying), then the old handler runs. */
  void installCrashHandler() {
    final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
    Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
      @Override
      public void uncaughtException(Thread t, Throwable e) {
        try {
          StringWriter sw = new StringWriter();
          e.printStackTrace(new PrintWriter(sw));
          String st = sw.toString();
          JSONObject j = event("crash").put("thread", t.getName()).put("error", String.valueOf(e))
              .put("stack", st.length() > 4000 ? st.substring(0, 4000) : st);
          enqueue(j.toString());
        } catch (Throwable ignored) { }
        if (prev != null) prev.uncaughtException(t, e);
      }
    });
  }

  /** Call from onCreate: reports whether the last run ended without onDestroy, then marks this one as running. */
  void appStart() {
    try {
      String prev = marker.exists() ? read(marker) : null;
      JSONObject j = event("app_start").put("unclean", prev != null).put("pid", Process.myPid());
      if (prev != null) { try { j.put("prev", new JSONObject(prev)); } catch (Exception bad) { j.put("prev", prev); } }
      send(j);
    } catch (Exception e) { Log.w(TAG, "frame log app_start: " + e); }
    state("created");
  }

  /** The marker holds the last lifecycle state: a kill while "resumed" happened on screen, "stopped" in the background. */
  void state(String s) {
    try {
      JSONObject j = new JSONObject().put("state", s).put("at", System.currentTimeMillis()).put("pid", Process.myPid());
      write(marker, j.toString(), false);
    } catch (Exception ignored) { }
  }

  void cleanExit() { marker.delete(); }

  void trim(Object level) {
    try { send(event("trim").put("level", level).put("name", trimName(level))); } catch (Exception ignored) { }
  }

  void mem() {
    try {
      ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
      ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
      am.getMemoryInfo(mi);
      Runtime rt = Runtime.getRuntime();
      send(event("mem").put("availMB", mi.availMem >> 20).put("totalMB", mi.totalMem >> 20).put("thresholdMB", mi.threshold >> 20)
          .put("lowMemory", mi.lowMemory).put("pssMB", Debug.getPss() >> 10).put("memoryClassMB", am.getMemoryClass())
          .put("javaUsedMB", (rt.totalMemory() - rt.freeMemory()) >> 20).put("nativeHeapMB", Debug.getNativeHeapAllocatedSize() >> 20));
    } catch (Exception e) { Log.w(TAG, "frame log mem: " + e); }
  }

  private JSONObject event(String kind) throws Exception {
    return new JSONObject().put("kind", kind).put("src", "app").put("at", System.currentTimeMillis());
  }

  /** Background POST; on failure the line waits in the queue file. Queued lines go first. */
  void send(final JSONObject j) {
    io.execute(new Runnable() {
      @Override
      public void run() {
        if (!flush()) { enqueue(j.toString()); return; }
        if (!post(j.toString())) enqueue(j.toString());
      }
    });
  }

  /** Called on start (crash from last run, events from offline time). */
  void flushLater() {
    io.execute(new Runnable() { @Override public void run() { flush(); } });
  }

  private boolean flush() {
    List<String> lines = new ArrayList<String>();
    synchronized (this) {
      if (!queue.exists()) return true;
      try {
        BufferedReader r = new BufferedReader(new FileReader(queue));
        for (String l; (l = r.readLine()) != null; ) if (!l.isEmpty()) lines.add(l);
        r.close();
      } catch (Exception e) { return false; }
    }
    int sent = 0;
    for (String l : lines) { if (!post(l)) break; sent++; }
    synchronized (this) {
      // rewrite with what is left (+ anything the crash handler appended meanwhile)
      List<String> now = new ArrayList<String>();
      try {
        BufferedReader r = new BufferedReader(new FileReader(queue));
        for (String l; (l = r.readLine()) != null; ) if (!l.isEmpty()) now.add(l);
        r.close();
      } catch (Exception e) { return false; }
      StringBuilder rest = new StringBuilder();
      for (int i = sent; i < now.size(); i++) rest.append(now.get(i)).append('\n');
      if (rest.length() == 0) queue.delete(); else write(queue, rest.toString(), false);
    }
    return sent == lines.size();
  }

  private synchronized void enqueue(String line) {
    if (queue.length() > QUEUE_MAX) return; // offline for a long time: keep the oldest (they explain the start)
    try {
      JSONObject j = new JSONObject(line);
      j.put("queued", true);
      write(queue, j.toString() + "\n", true);
    } catch (Exception ignored) { }
  }

  private boolean post(String line) {
    String o = origin;
    if (o == null) return false;
    HttpURLConnection c = null;
    try {
      JSONObject j = new JSONObject(line);
      if (!j.has("device") || j.isNull("device")) j.put("device", device == null ? "unknown" : device);
      byte[] body = j.toString().getBytes("UTF-8");
      c = (HttpURLConnection) new URL(o + "/api/frame-log").openConnection();
      c.setConnectTimeout(5000);
      c.setReadTimeout(5000);
      c.setDoOutput(true);
      c.setRequestMethod("POST");
      c.setRequestProperty("Content-Type", "application/json");
      c.setFixedLengthStreamingMode(body.length);
      OutputStream out = c.getOutputStream();
      out.write(body);
      out.close();
      int code = c.getResponseCode();
      return code == 200 || code == 400 || code == 413; // 4xx: the server won't take it, don't retry forever
    } catch (Exception e) {
      Log.w(TAG, "frame log post failed: " + e);
      return false;
    } finally {
      if (c != null) c.disconnect();
    }
  }

  private static String trimName(Object level) {
    if (!(level instanceof Integer)) return String.valueOf(level);
    switch ((Integer) level) {
      case 5: return "RUNNING_MODERATE";
      case 10: return "RUNNING_LOW";
      case 15: return "RUNNING_CRITICAL";
      case 20: return "UI_HIDDEN";
      case 40: return "BACKGROUND";
      case 60: return "MODERATE";
      case 80: return "COMPLETE";
      default: return "LEVEL_" + level;
    }
  }

  private static String read(File f) throws Exception {
    BufferedReader r = new BufferedReader(new FileReader(f));
    try { String l = r.readLine(); return l == null ? "{}" : l; } finally { r.close(); }
  }

  private static void write(File f, String s, boolean append) {
    try {
      FileOutputStream out = new FileOutputStream(f, append);
      out.write(s.getBytes("UTF-8"));
      out.close();
    } catch (Exception e) { Log.w(TAG, "frame log write: " + e); }
  }
}
