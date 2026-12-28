package com.zaheer.dailydiary.alarm;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import java.util.ArrayList;
import java.util.List;

public class AlarmDatabase extends SQLiteOpenHelper {
    private static final String DB_NAME = "daily_diary_alarms.db";
    private static final int DB_VERSION = 1;

    private static final String TABLE_ALARMS = "alarms";
    private static final String TABLE_FIRED = "fired_events";

    private static AlarmDatabase instance;

    public static synchronized AlarmDatabase getInstance(Context context) {
        if (instance == null) {
            instance = new AlarmDatabase(context.getApplicationContext());
        }
        return instance;
    }

    private AlarmDatabase(Context context) {
        super(context, DB_NAME, null, DB_VERSION);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE " + TABLE_ALARMS + " ("
                + "id TEXT PRIMARY KEY,"
                + "label TEXT NOT NULL DEFAULT '',"
                + "hour INTEGER NOT NULL,"
                + "minute INTEGER NOT NULL,"
                + "repeat_days TEXT NOT NULL DEFAULT '[]',"
                + "enabled INTEGER NOT NULL DEFAULT 1,"
                + "audio_source TEXT NOT NULL DEFAULT 'builtin',"
                + "audio_uri TEXT NOT NULL DEFAULT 'morning_bell',"
                + "audio_label TEXT NOT NULL DEFAULT 'Morning Bell',"
                + "volume INTEGER NOT NULL DEFAULT 85,"
                + "vibrate INTEGER NOT NULL DEFAULT 1,"
                + "difficulty TEXT NOT NULL DEFAULT 'easy',"
                + "question_count INTEGER NOT NULL DEFAULT 3,"
                + "snooze_enabled INTEGER NOT NULL DEFAULT 0,"
                + "snooze_minutes INTEGER NOT NULL DEFAULT 5,"
                + "snooze_max_attempts INTEGER NOT NULL DEFAULT 2,"
                + "snooze_used_count INTEGER NOT NULL DEFAULT 0,"
                + "next_trigger_at INTEGER NOT NULL DEFAULT 0,"
                + "snooze_until INTEGER NOT NULL DEFAULT 0,"
                + "created_at INTEGER NOT NULL,"
                + "updated_at INTEGER NOT NULL"
                + ")");
        db.execSQL("CREATE INDEX idx_alarms_enabled ON " + TABLE_ALARMS + "(enabled, next_trigger_at)");

        db.execSQL("CREATE TABLE " + TABLE_FIRED + " ("
                + "event_key TEXT PRIMARY KEY,"
                + "fired_at INTEGER NOT NULL"
                + ")");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        // Future migrations preserved cleanly without dropping user alarms.
    }

    private ContentValues toValues(AlarmRecord r) {
        ContentValues cv = new ContentValues();
        cv.put("id", r.id);
        cv.put("label", r.label != null ? r.label : "");
        cv.put("hour", r.hour);
        cv.put("minute", r.minute);
        cv.put("repeat_days", r.repeatDaysJson());
        cv.put("enabled", r.enabled ? 1 : 0);
        cv.put("audio_source", r.audioSource);
        cv.put("audio_uri", r.audioUri);
        cv.put("audio_label", r.audioLabel);
        cv.put("volume", r.volume);
        cv.put("vibrate", r.vibrate ? 1 : 0);
        cv.put("difficulty", r.difficulty);
        cv.put("question_count", r.questionCount);
        cv.put("snooze_enabled", r.snoozeEnabled ? 1 : 0);
        cv.put("snooze_minutes", r.snoozeMinutes);
        cv.put("snooze_max_attempts", r.snoozeMaxAttempts);
        cv.put("snooze_used_count", r.snoozeUsedCount);
        cv.put("next_trigger_at", r.nextTriggerAt);
        cv.put("snooze_until", r.snoozeUntil);
        cv.put("created_at", r.createdAt);
        cv.put("updated_at", r.updatedAt);
        return cv;
    }

    private AlarmRecord fromCursor(Cursor c) {
        AlarmRecord r = new AlarmRecord();
        r.id = c.getString(c.getColumnIndexOrThrow("id"));
        r.label = c.getString(c.getColumnIndexOrThrow("label"));
        r.hour = c.getInt(c.getColumnIndexOrThrow("hour"));
        r.minute = c.getInt(c.getColumnIndexOrThrow("minute"));
        r.repeatDays = AlarmRecord.parseRepeatDaysJson(c.getString(c.getColumnIndexOrThrow("repeat_days")));
        r.enabled = c.getInt(c.getColumnIndexOrThrow("enabled")) == 1;
        r.audioSource = c.getString(c.getColumnIndexOrThrow("audio_source"));
        r.audioUri = c.getString(c.getColumnIndexOrThrow("audio_uri"));
        r.audioLabel = c.getString(c.getColumnIndexOrThrow("audio_label"));
        r.volume = c.getInt(c.getColumnIndexOrThrow("volume"));
        r.vibrate = c.getInt(c.getColumnIndexOrThrow("vibrate")) == 1;
        r.difficulty = c.getString(c.getColumnIndexOrThrow("difficulty"));
        r.questionCount = c.getInt(c.getColumnIndexOrThrow("question_count"));
        r.snoozeEnabled = c.getInt(c.getColumnIndexOrThrow("snooze_enabled")) == 1;
        r.snoozeMinutes = c.getInt(c.getColumnIndexOrThrow("snooze_minutes"));
        r.snoozeMaxAttempts = c.getInt(c.getColumnIndexOrThrow("snooze_max_attempts"));
        r.snoozeUsedCount = c.getInt(c.getColumnIndexOrThrow("snooze_used_count"));
        r.nextTriggerAt = c.getLong(c.getColumnIndexOrThrow("next_trigger_at"));
        r.snoozeUntil = c.getLong(c.getColumnIndexOrThrow("snooze_until"));
        r.createdAt = c.getLong(c.getColumnIndexOrThrow("created_at"));
        r.updatedAt = c.getLong(c.getColumnIndexOrThrow("updated_at"));
        return r;
    }

    public synchronized void upsertAlarm(AlarmRecord record) {
        record.validateAndNormalize();
        record.updatedAt = System.currentTimeMillis();
        SQLiteDatabase db = getWritableDatabase();
        db.insertWithOnConflict(TABLE_ALARMS, null, toValues(record), SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized AlarmRecord getAlarmById(String id) {
        if (!AlarmRecord.isValidAlarmId(id)) return null;
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.query(TABLE_ALARMS, null, "id = ?", new String[]{id}, null, null, null)) {
            if (c.moveToFirst()) return fromCursor(c);
        }
        return null;
    }

    public synchronized List<AlarmRecord> getAllAlarms() {
        List<AlarmRecord> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.query(TABLE_ALARMS, null, null, null, null, null, "hour ASC, minute ASC, created_at ASC")) {
            while (c.moveToNext()) {
                out.add(fromCursor(c));
            }
        }
        return out;
    }

    public synchronized List<AlarmRecord> getEnabledAlarms() {
        List<AlarmRecord> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.query(TABLE_ALARMS, null, "enabled = 1", null, null, null, "next_trigger_at ASC")) {
            while (c.moveToNext()) {
                out.add(fromCursor(c));
            }
        }
        return out;
    }

    public synchronized boolean deleteAlarm(String id) {
        if (!AlarmRecord.isValidAlarmId(id)) return false;
        SQLiteDatabase db = getWritableDatabase();
        return db.delete(TABLE_ALARMS, "id = ?", new String[]{id}) > 0;
    }

    /**
     * Atomically marks an alarm trigger event as fired.
     * Returns true if this is the first time this event fired, false if duplicate.
     */
    public synchronized boolean markEventFiredIfNew(String eventKey) {
        if (eventKey == null || eventKey.trim().isEmpty()) return false;
        SQLiteDatabase db = getWritableDatabase();
        long now = System.currentTimeMillis();
        // Prune old fired event entries older than 7 days to keep DB compact.
        long cutoff = now - 7L * 24L * 60L * 60L * 1000L;
        db.delete(TABLE_FIRED, "fired_at < ?", new String[]{String.valueOf(cutoff)});

        ContentValues cv = new ContentValues();
        cv.put("event_key", eventKey);
        cv.put("fired_at", now);
        long inserted = db.insertWithOnConflict(TABLE_FIRED, null, cv, SQLiteDatabase.CONFLICT_IGNORE);
        return inserted != -1L;
    }
}
