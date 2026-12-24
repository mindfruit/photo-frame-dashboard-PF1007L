package com.mindfruit.kiosk;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Application;
import android.content.ComponentCallbacks2;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.InputType;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * This fork's kiosk additions, kept out of upstream's MainActivity, which only calls two hooks:
 *   onCreate (first line after super):        com.mindfruit.kiosk.Kiosk.install(this);
 *   showControls.run (first line):            if (Kiosk.onHold(MainActivity.this)) { exitArmed = false; return; }
 * Everything else rides on Android's own callbacks: activity lifecycle (frame log states, a new URL by intent,
 * clean exit), component callbacks (onTrimMemory / onLowMemory) and a WebChromeClient (page loaded).
 *
 * - Saved dashboard URL (survives reboots): set by intent
 *     adb shell am start -a android.intent.action.VIEW -d <url> -n com.wesbos.homehq/.MainActivity
 *   or two-finger hold -> Change dashboard URL. A launch without a URL gets the saved one (default DEFAULT_URL).
 * - Kiosk exit PIN: if admin (Settings, or Screens > screen) sets one, the hold asks for it first.
 *   The app GETs <dashboard origin>/api/kiosk/config?device=<id> on start, on Reload and every 5 min,
 *   and caches {salt, pinHash} in SharedPreferences so it still works offline. The device id is
 *   ?device= in the dashboard URL, else the page's localStorage 'deviceId' (what /api/state uses).
 * - Frame log (FrameLog): app start, crashes, lifecycle states, memory trim and snapshots go to /api/frame-log.
 * - Low memory: ask the page to drop off-screen photos, clear the WebView RAM cache, and on a critical trim
 *   reload the dashboard at most once every 15 min (a controlled reload beats an OOM kill to Settings).
 *   The same cache clear also runs every 30 min: overnight the process can grow while the system still
 *   reports plenty of free RAM, so trim never fires.
 */
public final class Kiosk {
  static final String TAG = "HomeHQ";
  static final String DEFAULT_URL = "http://192.168.7.237:5173/";
  static final long PIN_REFRESH_MS = 5 * 60 * 1000;
  static final long MEM_MS = 5 * 60 * 1000;
  static final long CACHE_MS = 30 * 60 * 1000;
  static final long RELOAD_COOLDOWN_MS = 15 * 60 * 1000;
  static final int TRIM_RUNNING_LOW = 10, TRIM_RUNNING_CRITICAL = 15, TRIM_COMPLETE = 80;

  private static Kiosk current; // the kiosk activity is singleTask: one at a time

  private final Activity a;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final FrameLog log;
  private WebView web;
  private Intent lastIntent;
  private AlertDialog pinDialog;
  private long lastReload;

  /** MainActivity.onCreate, first line after super: before it reads the intent's URL and builds the WebView. */
  public static void install(Activity activity) {
    current = new Kiosk(activity);
  }

  /** MainActivity's two-finger hold: our controls (PIN first when one is set). True = handled, skip upstream's menu. */
  public static boolean onHold(Activity activity) {
    Kiosk k = current;
    if (k == null || k.a != activity) return false;
    if (k.prefs().getString("pin_hash", null) != null) k.showPinDialog();
    else k.controls();
    return true;
  }

  private Kiosk(Activity activity) {
    a = activity;
    log = new FrameLog(a);
    log.installCrashHandler();
    String startUrl = a.getIntent().getDataString();
    if (startUrl != null) saveUrl(startUrl);
    else {
      log.target(originOf(savedUrl()), deviceId());
      a.setIntent(new Intent(a.getIntent()).setData(Uri.parse(savedUrl()))); // MainActivity loads the intent's URL
    }
    lastIntent = a.getIntent();
    lastReload = SystemClock.elapsedRealtime(); // no critical-memory reload in the first 15 min after start
    log.appStart(); // also sends what the last run left queued (its crash, offline events)
    handler.postDelayed(memTick, 60 * 1000);
    handler.postDelayed(cacheTick, CACHE_MS);
    handler.post(refreshPin); // fetch now (cached id/URL), then every 5 min
    a.getApplication().registerActivityLifecycleCallbacks(lifecycle);
    a.registerComponentCallbacks(memory);
  }

  private final Runnable refreshPin = new Runnable() {
    @Override
    public void run() {
      fetchKioskConfig();
      handler.removeCallbacks(this);
      handler.postDelayed(this, PIN_REFRESH_MS);
    }
  };

  /** Memory snapshot for the frame log: first one a minute after start, then every 5 min. */
  private final Runnable memTick = new Runnable() {
    @Override
    public void run() {
      log.mem();
      handler.removeCallbacks(this);
      handler.postDelayed(this, MEM_MS);
    }
  };

  /** Drop leftover decoded photos even when Android has not asked the app to trim. */
  private final Runnable cacheTick = new Runnable() {
    @Override
    public void run() {
      log.trim("cache");
      freeWebMemory(false);
      handler.removeCallbacks(this);
      handler.postDelayed(this, CACHE_MS);
    }
  };

  private final Application.ActivityLifecycleCallbacks lifecycle = new Application.ActivityLifecycleCallbacks() {
    @Override public void onActivityCreated(Activity x, Bundle b) { }
    @Override public void onActivityStarted(Activity x) {
      if (x != a || web != null) return;
      // MainActivity's content view is its WebView: learn the device id after each page load
      View v = ((ViewGroup) a.findViewById(android.R.id.content)).getChildAt(0);
      if (!(v instanceof WebView)) return;
      web = (WebView) v;
      web.setWebChromeClient(new WebChromeClient() {
        @Override
        public void onProgressChanged(WebView view, int progress) {
          if (progress == 100) learnDeviceId();
        }
      });
    }
    @Override public void onActivityResumed(Activity x) {
      if (x != a) return;
      log.state("resumed");
      // a new URL by intent (adb, or Change dashboard URL): MainActivity.onNewIntent already loads it; save it here
      Intent i = a.getIntent();
      if (i != lastIntent) {
        lastIntent = i;
        String url = i.getDataString();
        if (url != null) { saveUrl(url); fetchKioskConfig(); }
      }
    }
    @Override public void onActivityPaused(Activity x) { if (x == a) log.state("paused"); }
    @Override public void onActivityStopped(Activity x) { if (x == a) log.state("stopped"); }
    @Override public void onActivitySaveInstanceState(Activity x, Bundle b) { }
    @Override public void onActivityDestroyed(Activity x) {
      if (x != a) return;
      handler.removeCallbacksAndMessages(null);
      if (pinDialog != null) pinDialog.dismiss();
      a.getApplication().unregisterActivityLifecycleCallbacks(this);
      a.unregisterComponentCallbacks(memory);
      if (current == Kiosk.this) current = null;
      log.cleanExit(); // a run that ends without this was killed (out of memory, crash, force stop)
    }
  };

  private final ComponentCallbacks2 memory = new ComponentCallbacks2() {
    @Override public void onTrimMemory(int level) {
      log.trim(level);
      // 10/15 = foreground pressure; 20+ = UI hidden / background. Don't treat 20+ as critical: that would reload
      // every time Settings opens. COMPLETE (80) is the process being last in the LRU list.
      if (level == TRIM_RUNNING_LOW || level >= TRIM_RUNNING_CRITICAL) {
        freeWebMemory(level == TRIM_RUNNING_CRITICAL || level == TRIM_COMPLETE);
      }
    }
    @Override public void onLowMemory() {
      log.trim("low");
      freeWebMemory(true);
    }
    @Override public void onConfigurationChanged(Configuration c) { }
  };

  /** Drop decoded photos the page is no longer showing, then the WebView RAM cache. Critical: reload, with a cooldown. */
  private void freeWebMemory(final boolean critical) {
    handler.post(new Runnable() {
      @Override
      public void run() {
        if (web == null) return;
        try {
          web.evaluateJavascript("(function(){try{if(window.App&&App.releaseMemory)App.releaseMemory()}catch(e){}})()", null);
          web.clearCache(false);
        } catch (Exception e) {
          Log.w(TAG, "WebView memory release failed: " + e);
        }
        if (!critical) return;
        long now = SystemClock.elapsedRealtime();
        if (now - lastReload < RELOAD_COOLDOWN_MS) return;
        lastReload = now;
        Log.i(TAG, "Critical memory: reloading dashboard");
        web.reload();
      }
    });
  }

  /** The controls menu: upstream's three entries (launcher, Android settings, reload) plus Change dashboard URL. */
  private void controls() {
    Log.i(TAG, "Two-finger hold: opening controls");
    new AlertDialog.Builder(a)
        .setTitle("Home HQ")
        .setItems(new String[] {"Open launcher", "Android settings", "Reload dashboard", "Change dashboard URL"},
            (dialog, which) -> {
              if (which == 0) openLauncher();
              else if (which == 1) a.startActivity(new Intent(Settings.ACTION_SETTINGS));
              else if (which == 2) { if (web != null) web.reload(); fetchKioskConfig(); }
              else editUrl();
            })
        .setNegativeButton("Back to dashboard", null).show();
  }

  /** Same as upstream MainActivity.openLauncher (private there). */
  private void openLauncher() {
    Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
    for (ResolveInfo info : a.getPackageManager().queryIntentActivities(home, 0)) {
      String pkg = info.activityInfo.packageName;
      if (pkg.equals(a.getPackageName()) || pkg.equals("com.android.settings")) continue;
      a.startActivity(new Intent(home).setComponent(new ComponentName(pkg, info.activityInfo.name)));
      return;
    }
    a.startActivity(new Intent(Settings.ACTION_SETTINGS));
  }

  /** Same flags as upstream MainActivity.hideSystemUi (private there): immersive again after our dialog. */
  private void hideSystemUi() {
    a.getWindow().getDecorView().setSystemUiVisibility(
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }

  private SharedPreferences prefs() { return a.getSharedPreferences("kiosk", Context.MODE_PRIVATE); }

  /** The last URL sent by intent or typed in the controls; survives reboots. */
  private String savedUrl() { return prefs().getString("url", DEFAULT_URL); }

  private void saveUrl(String url) {
    prefs().edit().putString("url", url).apply();
    log.target(originOf(url), deviceId());
  }

  /** scheme://host:port of the dashboard URL (the frame log and kiosk config go to the same server), or null. */
  private static String originOf(String url) {
    try {
      Uri u = Uri.parse(url);
      if (u.getScheme() == null || u.getAuthority() == null) return null;
      return u.getScheme() + "://" + u.getAuthority();
    } catch (Exception e) { return null; }
  }

  private void editUrl() {
    final EditText field = new EditText(a);
    field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    field.setText(savedUrl());
    new AlertDialog.Builder(a)
        .setTitle("Dashboard URL")
        .setView(field)
        .setPositiveButton("Save", (d, w) -> {
          String url = field.getText().toString().trim();
          if (url.isEmpty()) return;
          if (!url.contains("://")) url = "http://" + url;
          // through MainActivity.onNewIntent (it cancels a pending retry and loads it); onResume then saves it
          a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url), a, a.getClass()));
        })
        .setNegativeButton("Cancel", null).show();
  }

  // ------------------------------------------------------------------ kiosk exit PIN

  /** ?device= in the dashboard URL wins (same rule as mindfruit/js/data.js), else the id the page saved. */
  private String deviceId() {
    try {
      String q = Uri.parse(savedUrl()).getQueryParameter("device");
      if (q != null && !q.isEmpty()) return q;
    } catch (Exception ignored) { }
    return prefs().getString("device", null);
  }

  /** After a page load, read the page's localStorage deviceId so the PIN lookup uses this screen's override. */
  private void learnDeviceId() {
    if (web == null) return;
    web.evaluateJavascript("(function(){try{return localStorage.getItem('deviceId')}catch(e){return null}})()",
        new ValueCallback<String>() {
          @Override
          public void onReceiveValue(String v) {
            if (v == null || v.equals("null") || v.length() < 3) return;
            String id = v.substring(1, v.length() - 1); // JSON string -> plain (ids are [\w.-])
            if (!id.matches("[\\w.-]{1,64}")) return;
            if (!id.equals(prefs().getString("device", null))) {
              prefs().edit().putString("device", id).apply();
              log.target(originOf(savedUrl()), deviceId());
              fetchKioskConfig();
            }
          }
        });
  }

  /** GET <origin>/api/kiosk/config in the background; only a good answer changes the cache. */
  private void fetchKioskConfig() {
    final String base;
    try {
      Uri u = Uri.parse(savedUrl());
      if (u.getScheme() == null || u.getAuthority() == null) return;
      base = u.getScheme() + "://" + u.getAuthority();
    } catch (Exception e) { return; }
    final String id = deviceId();
    new Thread(new Runnable() {
      @Override
      public void run() {
        HttpURLConnection c = null;
        try {
          String q = id == null ? "" : "?device=" + Uri.encode(id);
          c = (HttpURLConnection) new URL(base + "/api/kiosk/config" + q).openConnection();
          c.setConnectTimeout(5000);
          c.setReadTimeout(5000);
          c.setUseCaches(false);
          if (c.getResponseCode() != 200) { Log.w(TAG, "Kiosk config HTTP " + c.getResponseCode()); return; }
          InputStream in = c.getInputStream();
          ByteArrayOutputStream out = new ByteArrayOutputStream();
          byte[] buf = new byte[1024];
          for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
          JSONObject j = new JSONObject(out.toString("UTF-8"));
          SharedPreferences.Editor ed = prefs().edit();
          // Admin 'Clear lockout': a new lockoutResetAt (server clock; compared only for change) ends any cooldown.
          long reset = j.optLong("lockoutResetAt", 0);
          if (reset > 0 && reset != prefs().getLong("lockout_seen", 0)) {
            ed.putLong("lockout_seen", reset).putInt("pin_fails", 0).putLong("pin_cooldown_until", 0);
            Log.i(TAG, "Kiosk PIN: lockout cleared by admin");
          }
          if (j.isNull("pin") || !j.optBoolean("pin", false)) {
            ed.remove("pin_salt").remove("pin_hash");
            Log.i(TAG, "Kiosk PIN: none set");
          } else {
            String salt = j.optString("salt", ""), hash = j.optString("pinHash", "");
            if (salt.isEmpty() || !hash.matches("[0-9a-fA-F]{64}")) { Log.w(TAG, "Kiosk config: bad hash"); return; }
            ed.putString("pin_salt", salt).putString("pin_hash", hash);
            Log.i(TAG, "Kiosk PIN: set (" + j.optString("scope", "?") + ")");
          }
          ed.apply();
        } catch (Exception e) {
          Log.w(TAG, "Kiosk config fetch failed, keeping cached PIN: " + e);
        } finally {
          if (c != null) c.disconnect();
        }
      }
    }).start();
  }

  private int dp(int v) { return Math.round(v * a.getResources().getDisplayMetrics().density); }

  /** Numeric keypad (masked). 3 wrong tries -> 30 s cooldown, stored in prefs so reopening doesn't reset it. */
  private void showPinDialog() {
    if (pinDialog != null && pinDialog.isShowing()) return;
    final StringBuilder typed = new StringBuilder();
    final TextView dots = new TextView(a);
    dots.setTextSize(28);
    dots.setGravity(Gravity.CENTER);
    dots.setMinHeight(dp(44));
    final TextView msg = new TextView(a);
    msg.setGravity(Gravity.CENTER);
    msg.setTextSize(15);
    final GridLayout pad = new GridLayout(a);
    pad.setColumnCount(3);
    final Button[] keys = new Button[12];
    String[] labels = {"1", "2", "3", "4", "5", "6", "7", "8", "9", "\u232b", "0", "OK"};
    final Runnable[] tick = new Runnable[1];
    final Runnable redraw = new Runnable() {
      @Override
      public void run() {
        StringBuilder d = new StringBuilder();
        for (int i = 0; i < typed.length(); i++) d.append("\u25cf ");
        dots.setText(d.toString().trim());
      }
    };
    final Runnable checkCooldown = new Runnable() {
      @Override
      public void run() {
        long left = KioskPin.cooldownLeft(prefs().getLong("pin_cooldown_until", 0), System.currentTimeMillis());
        boolean locked = left > 0;
        for (Button b : keys) b.setEnabled(!locked);
        handler.removeCallbacks(tick[0]);
        if (locked) {
          msg.setText("Too many wrong tries. Try again in " + ((left + 999) / 1000) + " s");
          handler.postDelayed(tick[0], 250);
        } else if (msg.getText().toString().startsWith("Too many")) {
          msg.setText("Enter the kiosk PIN");
        }
      }
    };
    tick[0] = checkCooldown;
    for (int i = 0; i < 12; i++) {
      final String k = labels[i];
      Button b = new Button(a);
      b.setText(k);
      b.setTextSize(22);
      GridLayout.LayoutParams lp = new GridLayout.LayoutParams();
      lp.width = dp(84);
      lp.height = dp(64);
      lp.setMargins(dp(4), dp(4), dp(4), dp(4));
      b.setLayoutParams(lp);
      b.setOnClickListener(new View.OnClickListener() {
        @Override
        public void onClick(View v) {
          if (k.equals("OK")) {
            SharedPreferences p = prefs();
            if (KioskPin.matches(p.getString("pin_salt", null), p.getString("pin_hash", null), typed.toString())) {
              p.edit().putInt("pin_fails", 0).putLong("pin_cooldown_until", 0).apply();
              Log.i(TAG, "Kiosk PIN ok");
              pinDialog.dismiss();
              controls();
              return;
            }
            int fails = p.getInt("pin_fails", 0) + 1;
            typed.setLength(0);
            if (fails >= KioskPin.MAX_TRIES) {
              p.edit().putInt("pin_fails", 0).putLong("pin_cooldown_until", System.currentTimeMillis() + KioskPin.COOLDOWN_MS).apply();
            } else {
              p.edit().putInt("pin_fails", fails).apply();
              msg.setText("Wrong PIN (" + (KioskPin.MAX_TRIES - fails) + " left)");
            }
            checkCooldown.run();
          } else if (k.equals("\u232b")) {
            if (typed.length() > 0) typed.setLength(typed.length() - 1);
          } else if (typed.length() < 8) {
            typed.append(k);
          }
          redraw.run();
        }
      });
      keys[i] = b;
      pad.addView(b);
    }
    LinearLayout box = new LinearLayout(a);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER_HORIZONTAL);
    box.setPadding(dp(16), dp(8), dp(16), dp(8));
    box.addView(msg);
    box.addView(dots);
    box.addView(pad);
    msg.setText("Enter the kiosk PIN");
    pinDialog = new AlertDialog.Builder(a)
        .setTitle("Home HQ")
        .setView(box)
        .setNegativeButton("Back to dashboard", null)
        .create();
    pinDialog.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() {
      @Override
      public void onDismiss(android.content.DialogInterface d) {
        handler.removeCallbacks(tick[0]);
        hideSystemUi();
      }
    });
    pinDialog.setCanceledOnTouchOutside(false);
    pinDialog.show();
    checkCooldown.run();
  }

}
