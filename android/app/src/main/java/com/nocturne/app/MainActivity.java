package com.nocturne.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.ContentValues;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.HashMap;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;

public class MainActivity extends Activity {
    static final String DEFAULT_URL = "https://heat-quotes-tabs-hong.trycloudflare.com";
    static final String HOOK =
        "(function(){if(window.__nb)return;window.__nb=1;setInterval(function(){try{"
        + "var c=(typeof cur!=='undefined'&&cur&&typeof cur==='object')?cur:null;"
        + "var ms=navigator.mediaSession,m=ms&&ms.metadata;"
        + "var title=c?(c.title||''):(m?m.title:'');var artist=c?(c.artist||''):(m?m.artist:'');"
        + "if(!title)return;"
        + "var art=(c&&c.cover)?String(c.cover).replace('w300-h300','w512-h512'):((m&&m.artwork&&m.artwork.length)?m.artwork[0].src:'');"
        + "var a=(typeof au!=='undefined')?au:null;"
        + "var ap=!!(c&&a&&(c.src==='au'||c.aud));"
        + "var playing=ap?!a.paused:((typeof wantPlay!=='undefined')?!!wantPlay:(!!ms&&ms.playbackState==='playing'));"
        + "var pos=(ap&&isFinite(a.currentTime))?Math.floor(a.currentTime*1000):0;"
        + "var dur=(ap&&isFinite(a.duration))?Math.floor(a.duration*1000):0;"
        + "try{if(NB.flags)NB.flags(!!(c&&typeof isFav==='function'&&isFav(c.id)),typeof shufOn!=='undefined'&&!!shufOn)}catch(x){}"
        + "NB.update(title,artist||'',art,playing,pos,dur);"
        + "}catch(e){if(!window.__nbe){window.__nbe=1;NB.err(String(e))}}},1000)})();";

    static MainActivity inst;
    WebView web;
    SharedPreferences prefs;
    boolean dialogOpen = false, offlineShown = false, triedCache = false;
    ValueCallback<Uri[]> fileCb;

    static void js(final String code) {
        final MainActivity a = inst;
        if (a == null || a.web == null) return;
        a.web.post(() -> a.web.evaluateJavascript(code, null));
    }

    void toast(final String m) { /* pesan diagnostik dimatikan */ }
    boolean firstUpdate = true, hookToast = false;

    class Bridge {
        @JavascriptInterface
        public void err(String e) { toast("Hook error: " + e); }

        final HashMap<String, Object[]> saves = new HashMap<>();

        // Simpan lagu yang diunduh ke folder Musik/Nocturne di HP
        @JavascriptInterface
        public String saveBegin(String name, String mime) {
            try {
                String id = String.valueOf(System.nanoTime());
                OutputStream os; Object ref;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Audio.Media.DISPLAY_NAME, name);
                    v.put(MediaStore.Audio.Media.MIME_TYPE, mime);
                    v.put(MediaStore.Audio.Media.RELATIVE_PATH, "Music/Nocturne");
                    v.put(MediaStore.Audio.Media.IS_PENDING, 1);
                    Uri uri = getContentResolver().insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) return "";
                    os = getContentResolver().openOutputStream(uri);
                    ref = uri;
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "Nocturne");
                    dir.mkdirs();
                    File f = new File(dir, name);
                    os = new FileOutputStream(f);
                    ref = f;
                }
                if (os == null) return "";
                saves.put(id, new Object[]{os, ref, name});
                return id;
            } catch (Throwable e) { return ""; }
        }

        @JavascriptInterface
        public boolean saveChunk(String id, String b64) {
            try {
                Object[] s = saves.get(id);
                ((OutputStream) s[0]).write(Base64.decode(b64, Base64.DEFAULT));
                return true;
            } catch (Throwable e) { return false; }
        }

        @JavascriptInterface
        public String saveEnd(String id, boolean ok) {
            Object[] s = saves.remove(id);
            if (s == null) return "";
            try { ((OutputStream) s[0]).close(); } catch (Throwable e) { ok = false; }
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    Uri uri = (Uri) s[1];
                    if (ok) {
                        ContentValues v = new ContentValues();
                        v.put(MediaStore.Audio.Media.IS_PENDING, 0);
                        getContentResolver().update(uri, v, null, null);
                    } else getContentResolver().delete(uri, null, null);
                } else {
                    File f = (File) s[1];
                    if (ok) MediaScannerConnection.scanFile(MainActivity.this, new String[]{f.getAbsolutePath()}, null, null);
                    else f.delete();
                }
            } catch (Throwable e) { }
            return ok ? "Musik/Nocturne/" + s[2] : "";
        }

        // Warna latar & status bar mengikuti tema aplikasi
        @JavascriptInterface
        public void setTheme(final boolean light) {
            runOnUiThread(() -> {
                int bg = Color.parseColor(light ? "#f2f2f7" : "#000000");
                web.setBackgroundColor(bg);
                getWindow().setStatusBarColor(bg);
                getWindow().setNavigationBarColor(bg);
                View d = getWindow().getDecorView();
                int f = d.getSystemUiVisibility();
                int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                d.setSystemUiVisibility(light ? (f | mask) : (f & ~mask));
            });
        }

        @JavascriptInterface
        public void changeServer() { runOnUiThread(() -> askUrl("Ganti alamat server.")); }

        @JavascriptInterface
        public void flags(final boolean liked, final boolean shuf) {
            final MediaService s = MediaService.inst;
            if (s != null) s.main.post(() -> s.setFlags(liked, shuf));
        }

        @JavascriptInterface
        public void retry() { runOnUiThread(() -> { offlineShown = false; triedCache = false; web.getSettings().setCacheMode(WebSettings.LOAD_DEFAULT); web.loadUrl(prefs.getString("url", DEFAULT_URL)); }); }

        @JavascriptInterface
        public void chat(final String who, final String text, final String code) {
            if (visible) return; // saat aplikasi terbuka, pesan tampil di dalam aplikasi
            runOnUiThread(() -> notifyChat(who, text, code));
        }
        @JavascriptInterface
        public void update(final String t, final String a, final String u, final boolean p, final double pos, final double dur) {
            if (firstUpdate) { firstUpdate = false; toast("Hook aktif: " + t + " | playing=" + p); }
            final MediaService s = MediaService.inst;
            if (s != null) { s.main.post(() -> s.apply(t, a, u, p, (long) pos, (long) dur)); return; }
            if (!p) return;
            try {
                Intent i = new Intent(MainActivity.this, MediaService.class).setAction("update")
                    .putExtra("t", t).putExtra("a", a).putExtra("u", u).putExtra("p", p)
                    .putExtra("pos", (long) pos).putExtra("dur", (long) dur);
                startForegroundService(i);
            } catch (Throwable e) { toast("Gagal start service: " + e); }
        }
    }

    static boolean visible = false;
    final java.util.ArrayList<String> chatLines = new java.util.ArrayList<>();

    void notifyChat(String who, String text, String code) {
        try {
            android.app.NotificationManager nm = getSystemService(android.app.NotificationManager.class);
            if (Build.VERSION.SDK_INT >= 26)
                nm.createNotificationChannel(new android.app.NotificationChannel("nocturne_chat", "Chat room", android.app.NotificationManager.IMPORTANCE_HIGH));
            chatLines.add(who + ": " + text);
            while (chatLines.size() > 6) chatLines.remove(0);
            Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            android.app.PendingIntent pi = android.app.PendingIntent.getActivity(this, 5, open,
                android.app.PendingIntent.FLAG_IMMUTABLE | android.app.PendingIntent.FLAG_UPDATE_CURRENT);
            android.app.Notification.InboxStyle st = new android.app.Notification.InboxStyle();
            for (String l : chatLines) st.addLine(l);
            android.app.Notification n = new android.app.Notification.Builder(this, "nocturne_chat")
                .setSmallIcon(R.drawable.ic_note)
                .setContentTitle("Chat room " + code)
                .setContentText(who + ": " + text)
                .setStyle(st)
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setCategory(android.app.Notification.CATEGORY_MESSAGE)
                .setDefaults(android.app.Notification.DEFAULT_ALL)
                .build();
            nm.notify(88, n);
        } catch (Throwable e) { /* abaikan */ }
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        chatLines.clear();
        try { getSystemService(android.app.NotificationManager.class).cancel(88); } catch (Throwable e) { }
    }

    @Override
    protected void onPause() {
        visible = false;
        super.onPause();
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        inst = this;
        prefs = getSharedPreferences("nocturne", MODE_PRIVATE);
        if (Build.VERSION.SDK_INT >= 33)
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
        if (Build.VERSION.SDK_INT < 29)
            requestPermissions(new String[]{"android.permission.WRITE_EXTERNAL_STORAGE"}, 2);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0b0d17"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(new Bridge(), "NB");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                try { startActivityForResult(p.createIntent(), 77); }
                catch (Exception e) { fileCb = null; return false; }
                return true;
            }
            @Override
            public boolean onJsConfirm(WebView v, String url, String msg, final JsResult r) {
                new AlertDialog.Builder(MainActivity.this).setMessage(msg).setCancelable(false)
                    .setPositiveButton("OK", (d, w) -> r.confirm()).setNegativeButton("Batal", (d, w) -> r.cancel()).show();
                return true;
            }
            @Override
            public boolean onJsAlert(WebView v, String url, String msg, final JsResult r) {
                new AlertDialog.Builder(MainActivity.this).setMessage(msg).setCancelable(false)
                    .setPositiveButton("OK", (d, w) -> r.confirm()).show();
                return true;
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView v, String url) {
                if (url != null && url.startsWith("http")) { v.getSettings().setCacheMode(WebSettings.LOAD_DEFAULT); triedCache = false; }
                v.evaluateJavascript(HOOK, null);
                if (!hookToast) { hookToast = true; toast("Hook terpasang"); }
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) showOffline();
            }
            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                if (r.isForMainFrame() && e.getStatusCode() >= 500) showOffline();
            }
        });
        web.loadUrl(prefs.getString("url", DEFAULT_URL));
    }

    void showOffline() {
        if (offlineShown) return;
        if (!triedCache) {
            // coba buka aplikasi dari cache dulu (langsung ke Unduhan, tanpa layar error)
            triedCache = true;
            web.getSettings().setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
            web.loadUrl(prefs.getString("url", DEFAULT_URL));
            return;
        }
        offlineShown = true;
        String h = "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
            + "<body style='margin:0;background:#000;color:#fff;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;text-align:center;padding:24px;box-sizing:border-box'>"
            + "<div id='l' style='font-size:52px;margin-bottom:8px'>\uD83C\uDFB5</div><h2 style='margin:0 0 8px'>Tidak bisa terhubung</h2>"
            + "<p style='color:#98989f;margin:0 0 24px'>Periksa koneksi internet kamu, lalu coba lagi.</p>"
            + "<button onclick='NB.retry()' style='background:#ff375f;color:#fff;border:0;border-radius:99px;padding:14px 34px;font-size:16px;font-weight:600'>Coba lagi</button>"
            + "<script>var n=0;document.getElementById('l').onclick=function(){if(++n>=5){n=0;NB.changeServer()}}</script></body></html>";
        web.loadDataWithBaseURL(null, h, "text/html", "utf-8", null);
    }

    @Override
    protected void onActivityResult(int rc, int res, Intent d) {
        if (rc == 77 && fileCb != null) {
            fileCb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, d));
            fileCb = null;
            return;
        }
        super.onActivityResult(rc, res, d);
    }

    void askUrl(String msg) {
        if (dialogOpen) return;
        dialogOpen = true;
        final EditText in = new EditText(this);
        in.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        in.setText(prefs.getString("url", DEFAULT_URL));
        new AlertDialog.Builder(this)
            .setTitle("Alamat server")
            .setMessage(msg + "\nMasukkan alamat baru:")
            .setView(in)
            .setCancelable(false)
            .setPositiveButton("Simpan", (d, w) -> {
                String u = in.getText().toString().trim();
                if (!u.startsWith("http")) u = "https://" + u;
                prefs.edit().putString("url", u).apply();
                dialogOpen = false;
                web.loadUrl(u);
            })
            .setNegativeButton("Coba lagi", (d, w) -> { dialogOpen = false; web.reload(); })
            .show();
    }

    @Override
    public boolean onKeyDown(int code, KeyEvent e) {
        if (code == KeyEvent.KEYCODE_BACK) {
            if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
            return true;
        }
        return super.onKeyDown(code, e);
    }

    @Override
    protected void onDestroy() {
        inst = null;
        stopService(new Intent(this, MediaService.class));
        super.onDestroy();
    }
}
