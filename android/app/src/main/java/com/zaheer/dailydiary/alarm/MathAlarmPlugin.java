package com.zaheer.dailydiary.alarm;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.text.format.DateFormat;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.lang.ref.WeakReference;
import java.util.List;
import java.util.UUID;

@CapacitorPlugin(
        name = "MathAlarm",
        permissions = {
                @Permission(
                        alias = "notifications",
                        strings = { Manifest.permission.POST_NOTIFICATIONS }
                )
        }
)
public class MathAlarmPlugin extends Plugin {
    private static final String TAG = "MathAlarmPlugin";
    private static WeakReference<MathAlarmPlugin> activeInstance = new WeakReference<>(null);

    private MediaPlayer previewPlayer;

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        AlarmForegroundService.ensureNotificationChannel(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        stopPreviewPlayer();
        super.handleOnDestroy();
    }

    public static void notifyAlarmDismissed(String alarmId) {
        MathAlarmPlugin inst = activeInstance.get();
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("alarmId", alarmId != null ? alarmId : "");
        inst.notifyListeners("alarmDismissed", data, true);
    }

    public static void notifyAlarmSnoozed(String alarmId, long snoozeUntil) {
        MathAlarmPlugin inst = activeInstance.get();
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("alarmId", alarmId != null ? alarmId : "");
        data.put("snoozeUntil", snoozeUntil);
        inst.notifyListeners("alarmSnoozed", data, true);
    }

    private String generateAlarmId() {
        return "MA-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12).toUpperCase();
    }

    @PluginMethod
    public void getAlarms(PluginCall call) {
        try {
            List<AlarmRecord> alarms = AlarmDatabase.getInstance(getContext()).getAllAlarms();
            JSArray arr = new JSArray();
            for (AlarmRecord a : alarms) arr.put(a.toJSObject());
            JSObject ret = new JSObject();
            ret.put("alarms", arr);
            ret.put("is24Hour", DateFormat.is24HourFormat(getContext()));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not load alarms: " + e.getMessage());
        }
    }

    @PluginMethod
    public void createAlarm(PluginCall call) {
        try {
            JSObject input = call.getObject("alarm", call.getData());
            AlarmRecord record = AlarmRecord.fromJSObject(input, generateAlarmId());
            long now = System.currentTimeMillis();
            record.createdAt = now;
            record.updatedAt = now;
            record.snoozeUntil = 0L;
            record.snoozeUsedCount = 0;

            AlarmDatabase db = AlarmDatabase.getInstance(getContext());
            db.upsertAlarm(record);
            if (record.enabled) {
                AlarmScheduler.scheduleAlarm(getContext(), record);
            }
            JSObject ret = new JSObject();
            ret.put("alarm", record.toJSObject());
            call.resolve(ret);
        } catch (IllegalArgumentException iae) {
            call.reject(iae.getMessage());
        } catch (Exception e) {
            call.reject("Could not create alarm: " + e.getMessage());
        }
    }

    @PluginMethod
    public void updateAlarm(PluginCall call) {
        try {
            JSObject input = call.getObject("alarm", call.getData());
            String id = input.getString("id", "");
            if (!AlarmRecord.isValidAlarmId(id)) {
                call.reject("Invalid alarm ID.");
                return;
            }
            AlarmDatabase db = AlarmDatabase.getInstance(getContext());
            AlarmRecord existing = db.getAlarmById(id);
            if (existing == null) {
                call.reject("Alarm not found.");
                return;
            }
            AlarmRecord updated = AlarmRecord.fromJSObject(input, id);
            updated.createdAt = existing.createdAt;
            updated.updatedAt = System.currentTimeMillis();
            updated.snoozeUntil = 0L;
            updated.snoozeUsedCount = 0;

            AlarmScheduler.cancelAlarm(getContext(), id);
            db.upsertAlarm(updated);
            if (updated.enabled) {
                AlarmScheduler.scheduleAlarm(getContext(), updated);
            } else {
                updated.nextTriggerAt = 0L;
                db.upsertAlarm(updated);
            }

            JSObject ret = new JSObject();
            ret.put("alarm", updated.toJSObject());
            call.resolve(ret);
        } catch (IllegalArgumentException iae) {
            call.reject(iae.getMessage());
        } catch (Exception e) {
            call.reject("Could not update alarm: " + e.getMessage());
        }
    }

    @PluginMethod
    public void deleteAlarm(PluginCall call) {
        String id = call.getString("id", "");
        if (!AlarmRecord.isValidAlarmId(id)) {
            call.reject("Invalid alarm ID.");
            return;
        }
        AlarmScheduler.cancelAlarm(getContext(), id);
        if (id.equals(AlarmForegroundService.getActiveAlarmId())) {
            AlarmForegroundService.stopServiceNow(getContext());
        }
        boolean deleted = AlarmDatabase.getInstance(getContext()).deleteAlarm(id);
        JSObject ret = new JSObject();
        ret.put("deleted", deleted);
        call.resolve(ret);
    }

    @PluginMethod
    public void enableAlarm(PluginCall call) {
        setAlarmEnabledInternal(call, true);
    }

    @PluginMethod
    public void disableAlarm(PluginCall call) {
        setAlarmEnabledInternal(call, false);
    }

    private void setAlarmEnabledInternal(PluginCall call, boolean enabled) {
        String id = call.getString("id", "");
        if (!AlarmRecord.isValidAlarmId(id)) {
            call.reject("Invalid alarm ID.");
            return;
        }
        AlarmDatabase db = AlarmDatabase.getInstance(getContext());
        AlarmRecord alarm = db.getAlarmById(id);
        if (alarm == null) {
            call.reject("Alarm not found.");
            return;
        }
        alarm.enabled = enabled;
        alarm.snoozeUntil = 0L;
        alarm.snoozeUsedCount = 0;
        if (enabled) {
            AlarmScheduler.scheduleAlarm(getContext(), alarm);
        } else {
            AlarmScheduler.cancelAlarm(getContext(), id);
            alarm.nextTriggerAt = 0L;
            db.upsertAlarm(alarm);
        }
        JSObject ret = new JSObject();
        ret.put("alarm", alarm.toJSObject());
        call.resolve(ret);
    }

    @PluginMethod
    public void getAlarmPermissionStatus(PluginCall call) {
        call.resolve(buildPermissionStatus());
    }

    private JSObject buildPermissionStatus() {
        Context ctx = getContext();
        boolean exactAlarm = AlarmScheduler.canScheduleExactAlarms(ctx);

        boolean notifications = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notifications = getPermissionState("notifications") == PermissionState.GRANTED;
        } else {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                notifications = nm.areNotificationsEnabled();
            }
        }

        boolean fullScreenIntent = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                fullScreenIntent = nm.canUseFullScreenIntent();
            }
        }

        boolean ignoringBatteryOpt = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                ignoringBatteryOpt = pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            }
        }

        JSObject ret = new JSObject();
        ret.put("exactAlarm", exactAlarm);
        ret.put("notifications", notifications);
        ret.put("fullScreenIntent", fullScreenIntent);
        ret.put("batteryUnrestricted", ignoringBatteryOpt);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        return ret;
    }

    @PluginMethod
    public void requestAlarmPermissions(PluginCall call) {
        String type = call.getString("type", "notifications");
        if ("exactAlarm".equals(type)) {
            openExactAlarmSettingsInternal(call);
            return;
        }
        if ("fullScreenIntent".equals(type)) {
            openFullScreenIntentSettingsInternal(call);
            return;
        }
        if ("battery".equals(type)) {
            openBatterySettingsInternal(call);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (getPermissionState("notifications") != PermissionState.GRANTED) {
                requestPermissionForAlias("notifications", call, "notificationsCallback");
                return;
            }
        }
        call.resolve(buildPermissionStatus());
    }

    @PermissionCallback
    private void notificationsCallback(PluginCall call) {
        call.resolve(buildPermissionStatus());
    }

    private void openExactAlarmSettingsInternal(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception e) {
                Log.w(TAG, "Unable to open exact alarm settings.", e);
            }
        }
        call.resolve(buildPermissionStatus());
    }

    private void openFullScreenIntentSettingsInternal(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception e) {
                Log.w(TAG, "Unable to open full screen intent settings.", e);
            }
        }
        call.resolve(buildPermissionStatus());
    }

    private void openBatterySettingsInternal(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception e) {
                Log.w(TAG, "Unable to open battery settings.", e);
            }
        }
        call.resolve(buildPermissionStatus());
    }

    @PluginMethod
    public void selectSystemTone(PluginCall call) {
        try {
            Intent intent = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER);
            intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_ALARM);
            intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true);
            intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false);
            intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "Select Alarm Tone");
            String existing = call.getString("currentUri", "");
            if (AlarmRecord.isSafeContentUri(existing)) {
                intent.putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, Uri.parse(existing));
            }
            startActivityForResult(call, intent, "onSystemToneSelected");
        } catch (Exception e) {
            call.reject("Could not open system tone picker: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void onSystemToneSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }
        Uri uri;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            uri = result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri.class);
        } else {
            uri = result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI);
        }
        if (uri == null || !AlarmRecord.isSafeContentUri(uri.toString())) {
            call.reject("No valid alarm tone selected.");
            return;
        }
        String label = "System Alarm Tone";
        try {
            Ringtone ringtone = RingtoneManager.getRingtone(getContext(), uri);
            if (ringtone != null) {
                String title = ringtone.getTitle(getContext());
                if (title != null && !title.trim().isEmpty()) {
                    label = title.trim();
                }
            }
        } catch (Exception ignored) {}

        JSObject ret = new JSObject();
        ret.put("cancelled", false);
        ret.put("audioSource", "system");
        ret.put("audioUri", uri.toString());
        ret.put("audioLabel", label);
        call.resolve(ret);
    }

    @PluginMethod
    public void selectCustomAudio(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("audio/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav", "audio/ogg", "audio/*"
            });
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "onCustomAudioSelected");
        } catch (Exception e) {
            call.reject("Could not open audio file picker: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void onCustomAudioSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }
        Uri uri = result.getData().getData();
        if (!AlarmRecord.isSafeContentUri(uri.toString())) {
            call.reject("Selected audio URI is not supported.");
            return;
        }
        boolean persisted = false;
        try {
            int takeFlags = result.getData().getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
            if (takeFlags == 0) takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION;
            getContext().getContentResolver().takePersistableUriPermission(uri, takeFlags);
            persisted = true;
        } catch (SecurityException se) {
            Log.w(TAG, "Could not persist audio URI permission.", se);
        }

        String displayName = resolveDisplayName(uri);
        JSObject ret = new JSObject();
        ret.put("cancelled", false);
        ret.put("audioSource", "custom");
        ret.put("audioUri", uri.toString());
        ret.put("audioLabel", displayName);
        ret.put("persisted", persisted);
        call.resolve(ret);
    }

    private String resolveDisplayName(Uri uri) {
        ContentResolver cr = getContext().getContentResolver();
        try (Cursor c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String name = c.getString(0);
                if (name != null && !name.trim().isEmpty()) {
                    return name.trim().length() > 80 ? name.trim().substring(0, 80) : name.trim();
                }
            }
        } catch (Exception ignored) {}
        return "Custom Audio";
    }

    @PluginMethod
    public void previewAudio(PluginCall call) {
        stopPreviewPlayer();
        String source = call.getString("audioSource", "builtin");
        String uriStr = call.getString("audioUri", "morning_bell");
        int volume = Math.max(10, Math.min(100, call.getInt("volume", 85)));
        float gain = volume / 100.0f;

        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();

        try {
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(attrs);
            if ("builtin".equals(source)) {
                int resId = AlarmForegroundService.resolveRawToneResId(getContext(), uriStr);
                if (resId == 0) {
                    call.reject("Built-in tone not found.");
                    return;
                }
                mp.setDataSource(getContext(), Uri.parse("android.resource://" + getContext().getPackageName() + "/" + resId));
            } else {
                if (!AlarmRecord.isSafeContentUri(uriStr)) {
                    call.reject("Audio file URI is invalid.");
                    return;
                }
                mp.setDataSource(getContext(), Uri.parse(uriStr));
            }
            mp.setVolume(gain, gain);
            mp.setLooping(false);
            mp.setOnCompletionListener(player -> stopPreviewPlayer());
            mp.prepare();
            mp.start();
            previewPlayer = mp;

            JSObject ret = new JSObject();
            ret.put("playing", true);
            call.resolve(ret);
        } catch (Exception e) {
            stopPreviewPlayer();
            call.reject("Could not play selected audio. It may have been moved or access was revoked.");
        }
    }

    @PluginMethod
    public void stopPreview(PluginCall call) {
        stopPreviewPlayer();
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    private void stopPreviewPlayer() {
        if (previewPlayer != null) {
            try {
                if (previewPlayer.isPlaying()) previewPlayer.stop();
            } catch (Exception ignored) {}
            try {
                previewPlayer.release();
            } catch (Exception ignored) {}
            previewPlayer = null;
        }
    }

    @PluginMethod
    public void stopAlarm(PluginCall call) {
        stopPreviewPlayer();
        AlarmForegroundService.stopServiceNow(getContext());
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void dismissAlarm(PluginCall call) {
        stopPreviewPlayer();
        String id = call.getString("id", "");
        String activeId = AlarmForegroundService.getActiveAlarmId();
        boolean dismissed = false;
        if (activeId == null || id == null || id.trim().isEmpty()) {
            AlarmForegroundService.dismissCurrentAlarm(getContext());
            dismissed = true;
        } else if (AlarmRecord.isValidAlarmId(id) && id.trim().equals(activeId)) {
            AlarmForegroundService.dismissCurrentAlarm(getContext());
            dismissed = true;
        }
        JSObject ret = new JSObject();
        ret.put("dismissed", dismissed);
        call.resolve(ret);
    }

    @PluginMethod
    public void getActiveRingingAlarm(PluginCall call) {
        String activeId = AlarmForegroundService.getActiveAlarmId();
        JSObject ret = new JSObject();
        ret.put("ringing", AlarmForegroundService.isRinging());
        if (AlarmForegroundService.isRinging() && AlarmRecord.isValidAlarmId(activeId)) {
            AlarmRecord alarm = AlarmDatabase.getInstance(getContext()).getAlarmById(activeId);
            if (alarm != null) {
                ret.put("alarm", alarm.toJSObject());
            }
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void testRingAlarm(PluginCall call) {
        String id = call.getString("id", "");
        if (!AlarmRecord.isValidAlarmId(id)) {
            call.reject("Invalid alarm ID.");
            return;
        }
        AlarmRecord alarm = AlarmDatabase.getInstance(getContext()).getAlarmById(id);
        if (alarm == null) {
            call.reject("Alarm not found.");
            return;
        }
        Intent serviceIntent = new Intent(getContext(), AlarmForegroundService.class);
        serviceIntent.setAction(AlarmForegroundService.ACTION_START_ALARM);
        serviceIntent.putExtra(AlarmScheduler.EXTRA_ALARM_ID, alarm.id);
        serviceIntent.putExtra(AlarmScheduler.EXTRA_IS_SNOOZE, false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(serviceIntent);
        } else {
            getContext().startService(serviceIntent);
        }
        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }
}
