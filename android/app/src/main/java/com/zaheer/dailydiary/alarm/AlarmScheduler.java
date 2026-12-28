package com.zaheer.dailydiary.alarm;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;
import com.zaheer.dailydiary.MainActivity;
import java.util.Calendar;
import java.util.List;

public final class AlarmScheduler {
    private static final String TAG = "MathAlarmScheduler";

    public static final String ACTION_ALARM_TRIGGER = "com.zaheer.dailydiary.action.MATH_ALARM_TRIGGER";
    public static final String EXTRA_ALARM_ID = "alarm_id";
    public static final String EXTRA_SCHEDULED_AT = "scheduled_at";
    public static final String EXTRA_IS_SNOOZE = "is_snooze";

    private AlarmScheduler() {}

    public static int requestCodeFor(String alarmId, boolean isSnooze) {
        int base = alarmId == null ? 0 : (alarmId.hashCode() & 0x3FFFFFFF);
        return isSnooze ? (base | 0x40000000) : base;
    }

    public static boolean canScheduleExactAlarms(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return am.canScheduleExactAlarms();
        }
        return true;
    }

    /**
     * Computes next trigger timestamp in epoch millis for the given alarm relative to nowMillis.
     * repeatDays uses ISO day numbers: 1=Monday .. 7=Sunday. Empty = one-time alarm.
     */
    public static long computeNextTriggerAt(AlarmRecord alarm, long nowMillis) {
        if (alarm == null || !alarm.enabled) return 0L;
        if (alarm.snoozeUntil > nowMillis) {
            return alarm.snoozeUntil;
        }
        Calendar base = Calendar.getInstance();
        base.setTimeInMillis(nowMillis);

        Calendar candidate = (Calendar) base.clone();
        candidate.set(Calendar.HOUR_OF_DAY, alarm.hour);
        candidate.set(Calendar.MINUTE, alarm.minute);
        candidate.set(Calendar.SECOND, 0);
        candidate.set(Calendar.MILLISECOND, 0);

        if (alarm.repeatDays == null || alarm.repeatDays.isEmpty()) {
            if (candidate.getTimeInMillis() <= nowMillis + 500L) {
                candidate.add(Calendar.DAY_OF_YEAR, 1);
            }
            return candidate.getTimeInMillis();
        }

        for (int offset = 0; offset <= 7; offset++) {
            Calendar check = (Calendar) candidate.clone();
            check.add(Calendar.DAY_OF_YEAR, offset);
            int calDay = check.get(Calendar.DAY_OF_WEEK); // Sun=1, Mon=2 .. Sat=7
            int isoDay = calDay == Calendar.SUNDAY ? 7 : calDay - 1;
            if (alarm.repeatDays.contains(isoDay) && check.getTimeInMillis() > nowMillis + 500L) {
                return check.getTimeInMillis();
            }
        }
        return 0L;
    }

    public static long scheduleAlarm(Context context, AlarmRecord alarm) {
        return scheduleAlarmAfter(context, alarm, System.currentTimeMillis());
    }

    /**
     * Schedules the next trigger for an alarm strictly after {@code referenceNowMillis}.
     * Used by AlarmReceiver when advancing repeating alarms so an early broadcast
     * can never re-schedule the same occurrence seconds later.
     */
    public static long scheduleAlarmAfter(Context context, AlarmRecord alarm, long referenceNowMillis) {
        if (alarm == null || !alarm.enabled) {
            cancelAlarm(context, alarm != null ? alarm.id : null);
            return 0L;
        }
        long triggerAt = computeNextTriggerAt(alarm, referenceNowMillis);
        if (triggerAt <= 0L) {
            cancelAlarm(context, alarm.id);
            return 0L;
        }
        boolean isSnooze = alarm.snoozeUntil > referenceNowMillis && triggerAt == alarm.snoozeUntil;
        alarm.nextTriggerAt = triggerAt;
        AlarmDatabase.getInstance(context).upsertAlarm(alarm);

        scheduleExact(context, alarm.id, triggerAt, isSnooze);
        return triggerAt;
    }

    public static long scheduleSnooze(Context context, AlarmRecord alarm, int minutes) {
        int safeMinutes = Math.max(1, Math.min(30, minutes));
        long triggerAt = System.currentTimeMillis() + safeMinutes * 60_000L;
        alarm.snoozeUsedCount = Math.min(alarm.snoozeMaxAttempts, alarm.snoozeUsedCount + 1);
        alarm.snoozeUntil = triggerAt;
        alarm.nextTriggerAt = triggerAt;
        alarm.enabled = true;
        AlarmDatabase.getInstance(context).upsertAlarm(alarm);
        scheduleExact(context, alarm.id, triggerAt, true);
        return triggerAt;
    }

    private static void scheduleExact(Context context, String alarmId, long triggerAtMillis, boolean isSnooze) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent triggerIntent = new Intent(context, AlarmReceiver.class);
        triggerIntent.setAction(ACTION_ALARM_TRIGGER);
        triggerIntent.putExtra(EXTRA_ALARM_ID, alarmId);
        triggerIntent.putExtra(EXTRA_SCHEDULED_AT, triggerAtMillis);
        triggerIntent.putExtra(EXTRA_IS_SNOOZE, isSnooze);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent operation = PendingIntent.getBroadcast(
                context,
                requestCodeFor(alarmId, isSnooze),
                triggerIntent,
                flags
        );

        Intent showIntent = new Intent(context, MainActivity.class);
        showIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent showPending = PendingIntent.getActivity(
                context,
                requestCodeFor(alarmId, isSnooze),
                showIntent,
                flags
        );

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                Log.w(TAG, "Exact alarm permission not granted; falling back to inexact alarm.");
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, operation);
                return;
            }
            AlarmManager.AlarmClockInfo clockInfo = new AlarmManager.AlarmClockInfo(triggerAtMillis, showPending);
            am.setAlarmClock(clockInfo, operation);
            Log.i(TAG, "Scheduled alarm " + alarmId + " at " + triggerAtMillis + " (snooze=" + isSnooze + ")");
        } catch (SecurityException se) {
            Log.w(TAG, "SecurityException scheduling exact alarm; using fallback.", se);
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, operation);
            } catch (Exception ignored) {}
        }
    }

    public static void cancelAlarm(Context context, String alarmId) {
        if (alarmId == null || alarmId.isEmpty()) return;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        int flags = PendingIntent.FLAG_NO_CREATE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        for (boolean isSnooze : new boolean[]{false, true}) {
            Intent intent = new Intent(context, AlarmReceiver.class);
            intent.setAction(ACTION_ALARM_TRIGGER);
            PendingIntent pending = PendingIntent.getBroadcast(
                    context,
                    requestCodeFor(alarmId, isSnooze),
                    intent,
                    flags
            );
            if (pending != null) {
                am.cancel(pending);
                pending.cancel();
            }
        }
    }

    public static void rescheduleAllEnabled(Context context) {
        AlarmDatabase db = AlarmDatabase.getInstance(context);
        List<AlarmRecord> enabled = db.getEnabledAlarms();
        long now = System.currentTimeMillis();
        for (AlarmRecord alarm : enabled) {
            try {
                // If a snooze timestamp already passed during reboot/downtime, clear it so regular schedule resumes.
                if (alarm.snoozeUntil > 0L && alarm.snoozeUntil <= now) {
                    alarm.snoozeUntil = 0L;
                }
                scheduleAlarm(context, alarm);
            } catch (Exception e) {
                Log.e(TAG, "Failed rescheduling alarm " + alarm.id, e);
            }
        }
    }
}
