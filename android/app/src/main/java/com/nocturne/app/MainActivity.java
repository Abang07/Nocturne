package com.nocturne.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;

public class MainActivity extends Activity {
    static final String DEFAULT_URL = "https://heat-quotes-tabs-hong.trycloudflare.com";
    WebView web;
    SharedPreferences prefs;
    boolean dialogOpen = false;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("nocturne", MODE_PRIVATE);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0b0d17"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) askUrl("Tidak bisa terhubung ke server.");
            }
            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                if (r.isForMainFrame() && e.getStatusCode() >= 500) askUrl("Server tidak merespons (kode " + e.getStatusCode() + "). Alamat mungkin sudah berganti.");
            }
        });
        web.loadUrl(prefs.getString("url", DEFAULT_URL));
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
        if (code == KeyEvent.KEYCODE_BACK && web.canGoBack()) { web.goBack(); return true; }
        return super.onKeyDown(code, e);
    }
}
