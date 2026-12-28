package com.zaheer.dailydiary.alarm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;

public class AlarmReceiver extends BroadcastReceiver {
    private static final String TAG = "MathAlarmReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !AlarmScheduler.ACTION_ALARM_TRIGGER.equals(intent.getAction())) {
            return;
        }
        String alarmId = intent.getStringExtra(AlarmScheduler.EXTRA_ALARM_ID);
        long scheduledAt = intent.getLongExtra(AlarmScheduler.EXTRA_SCHEDULED_AT, 0L);
        boolean isSnooze = intent.getBooleanExtra(AlarmScheduler.EXTRA_IS_SNOOZE, false);

        if (!AlarmRecord.isValidAlarmId(alarmId)) {
            Log.w(TAG, "Ignoring alarm broadcast with invalid ID.");
            return;
        }

        // Duplicate trigger protection using SQLite atomic insert.
        long bucket = scheduledAt > 0L ? (scheduledAt / 60_000L) : (System.currentTimeMillis() / 60_000L);
        String eventKey = alarmId + ":" + (isSnooze ? "snz:" : "reg:") + bucket;
        AlarmDatabase db = AlarmDatabase.getInstance(context);
        if (!db.markEventFiredIfNew(eventKey)) {
            Log.w(TAG, "Duplicate alarm trigger ignored for " + eventKey);
            return;
        }

        AlarmRecord alarm = db.getAlarmById(alarmId);
        if (alarm == null || !alarm.enabled) {
            Log.i(TAG, "Alarm " + alarmId + " missing or disabled; skipping.");
            return;
        }

        // Acquire brief partial WakeLock while handing off to the foreground service.
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = null;
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DailyDiary:AlarmReceiver");
            wakeLock.acquire(10_000L);
        }

        try {
            if (!isSnooze) {
                alarm.snoozeUsedCount = 0;
                alarm.snoozeUntil = 0L;
                // Immediately schedule the next occurrence for repeating alarms so future days are never missed.
                if (alarm.repeatDays != null && !alarm.repeatDays.isEmpty()) {
                    long refAfter = Math.max(scheduledAt, System.currentTimeMillis()) + 61_000L;
                    db.upsertAlarm(alarm);
                    AlarmScheduler.scheduleAlarmAfter(context, alarm, refAfter);
                } else {
                    db.upsertAlarm(alarm);
                }
            } else {
                alarm.snoozeUntil = 0L;
                db.upsertAlarm(alarm);
            }

            Intent serviceIntent = new Intent(context, AlarmForegroundService.class);
            serviceIntent.setAction(AlarmForegroundService.ACTION_START_ALARM);
            serviceIntent.putExtra(AlarmScheduler.EXTRA_ALARM_ID, alarm.id);
            serviceIntent.putExtra(AlarmScheduler.EXTRA_IS_SNOOZE, isSnooze);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent);
            } else {
                context.startService(serviceIntent);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed starting alarm foreground service for " + alarmId, e);
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        }
    }
}
