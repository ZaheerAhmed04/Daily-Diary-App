package com.zaheer.dailydiary.alarm;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import com.zaheer.dailydiary.R;
import java.util.Locale;

public class AlarmForegroundService extends Service {
    private static final String TAG = "MathAlarmService";

    public static final String CHANNEL_ID = "daily_diary_math_alarm_v1";
    public static final int NOTIFICATION_ID = 41007;

    public static final String ACTION_START_ALARM = "com.zaheer.dailydiary.action.START_ALARM_SERVICE";
    public static final String ACTION_STOP_ALARM = "com.zaheer.dailydiary.action.STOP_ALARM_SERVICE";

    private static volatile String activeAlarmId = null;
    private static volatile boolean ringing = false;
    private static volatile boolean lastAudioFallbackUsed = false;

    private MediaPlayer mediaPlayer;
    private Vibrator vibrator;
    private PowerManager.WakeLock wakeLock;
    private AudioManager audioManager;
    private int originalAlarmVolume = -1;

    public static String getActiveAlarmId() {
        return activeAlarmId;
    }

    public static boolean isRinging() {
        return ringing;
    }

    public static boolean wasAudioFallbackUsed() {
        return lastAudioFallbackUsed;
    }

    public static void dismissCurrentAlarm(Context context) {
        String id = activeAlarmId;
        if (id != null) {
            AlarmDatabase db = AlarmDatabase.getInstance(context);
            AlarmRecord alarm = db.getAlarmById(id);
            if (alarm != null) {
                alarm.snoozeUntil = 0L;
                alarm.snoozeUsedCount = 0;
                if (alarm.repeatDays == null || alarm.repeatDays.isEmpty()) {
                    alarm.enabled = false;
                    alarm.nextTriggerAt = 0L;
                    AlarmScheduler.cancelAlarm(context, alarm.id);
                }
                db.upsertAlarm(alarm);
            }
        }
        stopServiceNow(context);
    }

    public static void stopServiceNow(Context context) {
        Intent stopIntent = new Intent(context, AlarmForegroundService.class);
        stopIntent.setAction(ACTION_STOP_ALARM);
        context.stopService(stopIntent);
        activeAlarmId = null;
        ringing = false;
    }

    public static void ensureNotificationChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return;

        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Math Alarm",
                NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("High-priority alerts for scheduled Math Alarms.");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.setBypassDnd(true);
        channel.enableVibration(false); // Controlled manually with loop pattern
        channel.setSound(null, null);  // Played via MediaPlayer with USAGE_ALARM
        nm.createNotificationChannel(channel);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            vibrator = vm != null ? vm.getDefaultVibrator() : null;
        } else {
            vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        }
        ensureNotificationChannel(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_STOP_ALARM.equals(action)) {
            cleanupResources();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }

        String alarmId = intent.getStringExtra(AlarmScheduler.EXTRA_ALARM_ID);
        if (!AlarmRecord.isValidAlarmId(alarmId)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        AlarmRecord alarm = AlarmDatabase.getInstance(this).getAlarmById(alarmId);
        if (alarm == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        // Prevent duplicate playback restarts for the same active alarm.
        if (ringing && alarmId.equals(activeAlarmId)) {
            launchRingActivity(alarmId);
            return START_STICKY;
        }

        activeAlarmId = alarmId;
        ringing = true;
        lastAudioFallbackUsed = false;

        Notification notification = buildNotification(alarm);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        acquireWakeLock();
        startAudio(alarm);
        if (alarm.vibrate) {
            startVibration();
        }
        launchRingActivity(alarmId);

        return START_STICKY;
    }

    private Notification buildNotification(AlarmRecord alarm) {
        Intent fullScreenIntent = new Intent(this, AlarmRingActivity.class);
        fullScreenIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        fullScreenIntent.putExtra(AlarmScheduler.EXTRA_ALARM_ID, alarm.id);

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent fullScreenPending = PendingIntent.getActivity(this, NOTIFICATION_ID, fullScreenIntent, piFlags);

        String timeText = String.format(Locale.getDefault(), "%02d:%02d", alarm.hour, alarm.minute);
        String title = alarm.label != null && !alarm.label.isEmpty() ? alarm.label : "Math Alarm";
        String body = timeText + " — Solve " + alarm.questionCount + " " + alarm.difficulty + " math question"
                + (alarm.questionCount == 1 ? "" : "s") + " to stop.";

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setContentIntent(fullScreenPending)
                .setFullScreenIntent(fullScreenPending, true)
                .build();
    }

    private void launchRingActivity(String alarmId) {
        try {
            Intent ringIntent = new Intent(this, AlarmRingActivity.class);
            ringIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            ringIntent.putExtra(AlarmScheduler.EXTRA_ALARM_ID, alarmId);
            startActivity(ringIntent);
        } catch (Exception e) {
            Log.w(TAG, "Direct startActivity blocked; relying on full-screen notification intent.", e);
        }
    }

    private void acquireWakeLock() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm == null) return;
        if (wakeLock == null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DailyDiary:MathAlarmService");
            wakeLock.setReferenceCounted(false);
        }
        // Safe 10-minute cap prevents runaway battery drain if abandoned.
        wakeLock.acquire(10L * 60_000L);
    }

    private void startAudio(AlarmRecord alarm) {
        stopAudio();

        float gain = Math.max(0.1f, Math.min(1.0f, alarm.volume / 100.0f));
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();

        if (audioManager != null) {
            try {
                int maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_ALARM);
                originalAlarmVolume = audioManager.getStreamVolume(AudioManager.STREAM_ALARM);
                int target = Math.max(1, Math.round(maxVol * gain));
                audioManager.setStreamVolume(AudioManager.STREAM_ALARM, target, 0);
            } catch (Exception ignored) {
                // Respect device Do Not Disturb / policy restrictions.
            }
        }

        if ("builtin".equals(alarm.audioSource)) {
            if (tryStartBuiltin(alarm.audioUri, attrs, gain)) return;
        } else if (AlarmRecord.isSafeContentUri(alarm.audioUri)) {
            if (tryStartUri(Uri.parse(alarm.audioUri), attrs, gain)) return;
            Log.w(TAG, "Selected audio URI unavailable; falling back to Morning Bell.");
            lastAudioFallbackUsed = true;
        }

        // Guaranteed offline fallback tone.
        tryStartBuiltin("morning_bell", attrs, gain);
    }

    private boolean tryStartBuiltin(String toneId, AudioAttributes attrs, float gain) {
        int resId = resolveRawToneResId(this, toneId);
        if (resId == 0) return false;
        MediaPlayer mp = null;
        try {
            Uri rawUri = Uri.parse("android.resource://" + getPackageName() + "/" + resId);
            mp = new MediaPlayer();
            mp.setAudioAttributes(attrs);
            mp.setDataSource(this, rawUri);
            mp.setLooping(true);
            mp.setVolume(gain, gain);
            mp.prepare();
            mp.start();
            mediaPlayer = mp;
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Failed playing built-in tone: " + toneId, e);
            if (mp != null) {
                try { mp.release(); } catch (Exception ignored) {}
            }
            return false;
        }
    }

    private boolean tryStartUri(Uri uri, AudioAttributes attrs, float gain) {
        MediaPlayer mp = null;
        try {
            mp = new MediaPlayer();
            mp.setAudioAttributes(attrs);
            mp.setDataSource(this, uri);
            mp.setLooping(true);
            mp.setVolume(gain, gain);
            mp.prepare();
            mp.start();
            mediaPlayer = mp;
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Failed playing audio URI: " + uri, e);
            if (mp != null) {
                try { mp.release(); } catch (Exception ignored) {}
            }
            return false;
        }
    }

    public static int resolveRawToneResId(Context context, String toneId) {
        String safe = AlarmRecord.ALLOWED_BUILTIN_TONES.contains(toneId) ? toneId : "morning_bell";
        return context.getResources().getIdentifier(safe, "raw", context.getPackageName());
    }

    private void startVibration() {
        stopVibration();
        if (vibrator == null || !vibrator.hasVibrator()) return;
        long[] pattern = new long[]{0, 600, 350, 600, 600};
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                VibrationAttributes attrs = new VibrationAttributes.Builder()
                        .setUsage(VibrationAttributes.USAGE_ALARM)
                        .build();
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0), attrs);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            } else {
                vibrator.vibrate(pattern, 0);
            }
        } catch (Exception e) {
            Log.w(TAG, "Vibration unavailable.", e);
        }
    }

    private void stopAudio() {
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
            } catch (Exception ignored) {}
            try {
                mediaPlayer.release();
            } catch (Exception ignored) {}
            mediaPlayer = null;
        }
        if (audioManager != null && originalAlarmVolume >= 0) {
            try {
                audioManager.setStreamVolume(AudioManager.STREAM_ALARM, originalAlarmVolume, 0);
            } catch (Exception ignored) {}
            originalAlarmVolume = -1;
        }
    }

    private void stopVibration() {
        if (vibrator != null) {
            try { vibrator.cancel(); } catch (Exception ignored) {}
        }
    }

    private void cleanupResources() {
        stopAudio();
        stopVibration();
        if (wakeLock != null && wakeLock.isHeld()) {
            try { wakeLock.release(); } catch (Exception ignored) {}
        }
        activeAlarmId = null;
        ringing = false;
    }

    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    @Override
    public void onDestroy() {
        cleanupResources();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
