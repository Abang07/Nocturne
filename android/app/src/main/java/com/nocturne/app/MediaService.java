package com.nocturne.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.widget.Toast;

import java.io.InputStream;
import java.net.URL;

public class MediaService extends Service {
    static final String CH = "nocturne_media";
    static final int ID = 7;
    static MediaService inst;

    final Handler main = new Handler(Looper.getMainLooper());
    MediaSession session;
    NotificationManager nm;
    PowerManager.WakeLock wl;
    String title = "Nocturne", artist = "", artUrl = "";
    Bitmap art;
    boolean playing = false, fg = false;
    long position = 0, duration = 0;
    boolean liked = false, shuf = false;
    AudioManager am;
    AudioFocusRequest focusReq;
    boolean hasFocus = false, pausedByFocus = false;

    final AudioManager.OnAudioFocusChangeListener focusL = ch -> {
        switch (ch) {
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:
                // aplikasi lain (mis. status WhatsApp) mulai bersuara: jeda dulu
                if (playing) {
                    pausedByFocus = true;
                    MainActivity.js("document.getElementById('pp2').click()");
                }
                break;
            case AudioManager.AUDIOFOCUS_GAIN:
                // aplikasi lain selesai: lanjutkan otomatis
                if (pausedByFocus) {
                    pausedByFocus = false;
                    MainActivity.js("document.getElementById('pp2').click()");
                }
                break;
            case AudioManager.AUDIOFOCUS_LOSS:
                // diambil permanen (mis. buka pemutar lain): jeda, tidak lanjut sendiri
                hasFocus = false;
                pausedByFocus = false;
                if (playing) MainActivity.js("document.getElementById('pp2').click()");
                break;
        }
    };

    void getFocus() {
        if (hasFocus || am == null) return;
        try {
            if (focusReq == null) {
                focusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .setOnAudioFocusChangeListener(focusL, main)
                    .build();
            }
            hasFocus = am.requestAudioFocus(focusReq) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } catch (Throwable e) { /* abaikan */ }
    }

    void dropFocus() {
        try { if (am != null && focusReq != null) am.abandonAudioFocusRequest(focusReq); } catch (Throwable e) { }
        hasFocus = false;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        inst = this;
        nm = getSystemService(NotificationManager.class);
        am = getSystemService(AudioManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH, "Pemutar musik", NotificationManager.IMPORTANCE_LOW));
        session = new MediaSession(this, "Nocturne");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { MainActivity.js("document.getElementById('pp2').click()"); }
            @Override public void onPause() { MainActivity.js("document.getElementById('pp2').click()"); }
            @Override public void onSkipToNext() { MainActivity.js("document.querySelector('[data-act=next]').click()"); }
            @Override public void onSkipToPrevious() { MainActivity.js("document.querySelector('[data-act=prev]').click()"); }
            @Override public void onSeekTo(long pos) {
                position = pos;
                MainActivity.js("if(typeof au!=='undefined')au.currentTime=" + (pos / 1000.0));
                setState();
            }
            @Override public void onCustomAction(String action, Bundle extras) {
                if ("heart".equals(action)) MainActivity.js("document.querySelector('[data-act=heart]').click()");
                else if ("shuffle".equals(action)) MainActivity.js("document.getElementById('shufb').click()");
            }
        });
        session.setActive(true);
        PowerManager pm = getSystemService(PowerManager.class);
        wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nocturne:play");
    }

    @Override
    public int onStartCommand(Intent i, int flags, int startId) {
        if (i == null || i.getAction() == null) return START_NOT_STICKY;
        try {
        switch (i.getAction()) {
            case "update":
                startFg(build());
                apply(i.getStringExtra("t"), i.getStringExtra("a"), i.getStringExtra("u"), i.getBooleanExtra("p", true),
                    i.getLongExtra("pos", 0), i.getLongExtra("dur", 0));
                break;
            case "pp": MainActivity.js("document.getElementById('pp2').click()"); break;
            case "next": MainActivity.js("document.querySelector('[data-act=next]').click()"); break;
            case "prev": MainActivity.js("document.querySelector('[data-act=prev]').click()"); break;
        }
        } catch (final Throwable e) {
            /* abaikan */
        }
        return START_NOT_STICKY;
    }

    void startFg(Notification n) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(ID, n);
        fg = true;
    }

    void apply(String t, String a, String u, boolean p, long pos, long dur) {
        if (t == null) t = "";
        if (a == null) a = "";
        if (u == null) u = "";
        String nt = t.isEmpty() ? "Nocturne" : t;
        boolean newArt = !u.equals(artUrl);
        boolean meta = !nt.equals(title) || !a.equals(artist) || newArt || dur != duration;
        boolean stateChanged = p != playing;
        title = nt;
        artist = a;
        playing = p;
        position = pos;
        duration = dur;
        if (newArt) {
            artUrl = u;
            art = null;
            if (u.startsWith("http")) loadArt(u);
        }
        if (playing) { pausedByFocus = false; getFocus(); }
        else if (!pausedByFocus) dropFocus();
        if (playing && !wl.isHeld()) wl.acquire(6 * 60 * 60 * 1000L);
        if (!playing && wl.isHeld()) wl.release();
        if (meta) setMeta(); else setState();
        if (meta || stateChanged) show();
    }

    void setFlags(boolean l, boolean sh) {
        if (l == liked && sh == shuf) return;
        liked = l;
        shuf = sh;
        setState();
    }

    void loadArt(final String u) {
        new Thread(() -> {
            try {
                InputStream in = new URL(u).openStream();
                final Bitmap b = BitmapFactory.decodeStream(in);
                in.close();
                main.post(() -> {
                    if (u.equals(artUrl)) { art = b; setMeta(); show(); }
                });
            } catch (Exception ignored) { }
        }).start();
    }

    void setMeta() {
        MediaMetadata.Builder mb = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist);
        if (duration > 0) mb.putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (art != null) mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        session.setMetadata(mb.build());
        setState();
    }

    void setState() {
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
            .addCustomAction("heart", liked ? "Batal suka" : "Suka", liked ? R.drawable.ic_heart_fill : R.drawable.ic_heart)
            .addCustomAction("shuffle", shuf ? "Acak mati" : "Acak", shuf ? R.drawable.ic_shuffle_on : R.drawable.ic_shuffle)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, position, playing ? 1f : 0f)
            .build());
    }

    void show() {
        Notification n = build();
        if (playing) {
            if (!fg) startFg(n); else nm.notify(ID, n);
        } else {
            if (fg) { stopForeground(Service.STOP_FOREGROUND_DETACH); fg = false; }
            nm.notify(ID, n);
        }
    }

    PendingIntent act(String action, int code) {
        Intent i = new Intent(this, MediaService.class).setAction(action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    Notification build() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = new Notification.Builder(this, CH)
            .setSmallIcon(R.drawable.ic_note)
            .setContentTitle(title)
            .setContentText(artist)
            .setContentIntent(content)
            .setOngoing(playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(new Notification.Action.Builder(Icon.createWithResource(this, android.R.drawable.ic_media_previous), "Sebelumnya", act("prev", 1)).build())
            .addAction(new Notification.Action.Builder(Icon.createWithResource(this,
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play), playing ? "Jeda" : "Putar", act("pp", 2)).build())
            .addAction(new Notification.Action.Builder(Icon.createWithResource(this, android.R.drawable.ic_media_next), "Berikutnya", act("next", 3)).build())
            .setStyle(new Notification.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2));
        if (art != null) b.setLargeIcon(art);
        return b.build();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) { stopSelf(); }

    @Override
    public void onDestroy() {
        inst = null;
        dropFocus();
        if (wl != null && wl.isHeld()) wl.release();
        if (session != null) session.release();
        nm.cancel(ID);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
