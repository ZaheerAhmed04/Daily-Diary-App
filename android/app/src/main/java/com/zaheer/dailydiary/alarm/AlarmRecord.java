package com.zaheer.dailydiary.alarm;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class AlarmRecord {
    public static final Set<String> ALLOWED_AUDIO_SOURCES = new HashSet<>(Arrays.asList("builtin", "system", "custom"));
    public static final Set<String> ALLOWED_BUILTIN_TONES = new HashSet<>(Arrays.asList(
            "morning_bell",
            "gentle_wake",
            "classic_alarm",
            "digital_alarm",
            "sunrise",
            "strong_wake_up"
    ));
    public static final Set<String> ALLOWED_DIFFICULTIES = new HashSet<>(Arrays.asList("easy", "medium", "hard", "expert"));
    public static final Set<Integer> ALLOWED_QUESTION_COUNTS = new HashSet<>(Arrays.asList(1, 3, 5, 10));

    public String id;
    public String label;
    public int hour;            // 0..23
    public int minute;          // 0..59
    public List<Integer> repeatDays; // 1=Mon .. 7=Sun; empty = one-time
    public boolean enabled;
    public String audioSource;  // builtin | system | custom
    public String audioUri;     // builtin tone key or safe content:// URI
    public String audioLabel;
    public int volume;          // 10..100
    public boolean vibrate;
    public String difficulty;   // easy | medium | hard | expert
    public int questionCount;   // 1 | 3 | 5 | 10
    public boolean snoozeEnabled;
    public int snoozeMinutes;   // 1..30
    public int snoozeMaxAttempts; // 1..5
    public int snoozeUsedCount; // 0..snoozeMaxAttempts
    public long nextTriggerAt;  // epoch millis (0 if disabled)
    public long snoozeUntil;    // epoch millis (0 if not snoozed)
    public long createdAt;
    public long updatedAt;

    public AlarmRecord() {
        this.label = "";
        this.repeatDays = new ArrayList<>();
        this.enabled = true;
        this.audioSource = "builtin";
        this.audioUri = "morning_bell";
        this.audioLabel = "Morning Bell";
        this.volume = 85;
        this.vibrate = true;
        this.difficulty = "easy";
        this.questionCount = 3;
        this.snoozeEnabled = false;
        this.snoozeMinutes = 5;
        this.snoozeMaxAttempts = 2;
        this.snoozeUsedCount = 0;
        this.nextTriggerAt = 0L;
        this.snoozeUntil = 0L;
        long now = System.currentTimeMillis();
        this.createdAt = now;
        this.updatedAt = now;
    }

    public static boolean isValidAlarmId(String id) {
        return id != null && id.matches("^[A-Za-z0-9_-]{4,64}$");
    }

    public static boolean isSafeContentUri(String uri) {
        if (uri == null) return false;
        String trimmed = uri.trim();
        if (trimmed.isEmpty() || trimmed.length() > 2000) return false;
        // Restrict strictly to content:// or android.resource:// URIs; never arbitrary file:// paths.
        return trimmed.startsWith("content://") || trimmed.startsWith("android.resource://");
    }

    public static List<Integer> normalizeRepeatDays(List<Integer> rawDays) {
        if (rawDays == null || rawDays.isEmpty()) return new ArrayList<>();
        Set<Integer> unique = new HashSet<>();
        for (Integer d : rawDays) {
            if (d != null && d >= 1 && d <= 7) unique.add(d);
        }
        List<Integer> sorted = new ArrayList<>(unique);
        Collections.sort(sorted);
        return sorted;
    }

    public void validateAndNormalize() {
        if (!isValidAlarmId(this.id)) {
            throw new IllegalArgumentException("Invalid alarm ID.");
        }
        this.label = this.label == null ? "" : this.label.trim().replaceAll("\\s+", " ");
        if (this.label.length() > 60) {
            this.label = this.label.substring(0, 60).trim();
        }
        if (this.hour < 0 || this.hour > 23) {
            throw new IllegalArgumentException("Hour must be between 0 and 23.");
        }
        if (this.minute < 0 || this.minute > 59) {
            throw new IllegalArgumentException("Minute must be between 0 and 59.");
        }
        this.repeatDays = normalizeRepeatDays(this.repeatDays);

        String src = this.audioSource == null ? "builtin" : this.audioSource.trim().toLowerCase();
        if (!ALLOWED_AUDIO_SOURCES.contains(src)) {
            throw new IllegalArgumentException("Invalid audio source.");
        }
        this.audioSource = src;

        String uri = this.audioUri == null ? "" : this.audioUri.trim();
        if ("builtin".equals(src)) {
            if (!ALLOWED_BUILTIN_TONES.contains(uri)) {
                uri = "morning_bell";
            }
        } else {
            if (!isSafeContentUri(uri)) {
                throw new IllegalArgumentException("Invalid audio URI.");
            }
        }
        this.audioUri = uri;

        this.audioLabel = this.audioLabel == null ? "" : this.audioLabel.trim();
        if (this.audioLabel.length() > 80) {
            this.audioLabel = this.audioLabel.substring(0, 80).trim();
        }
        if (this.audioLabel.isEmpty() && "builtin".equals(src)) {
            this.audioLabel = builtinToneLabel(uri);
        }

        this.volume = Math.max(10, Math.min(100, this.volume));

        String diff = this.difficulty == null ? "easy" : this.difficulty.trim().toLowerCase();
        if (!ALLOWED_DIFFICULTIES.contains(diff)) {
            throw new IllegalArgumentException("Invalid difficulty level.");
        }
        this.difficulty = diff;

        if (!ALLOWED_QUESTION_COUNTS.contains(this.questionCount)) {
            throw new IllegalArgumentException("Question count must be 1, 3, 5, or 10.");
        }

        this.snoozeMinutes = Math.max(1, Math.min(30, this.snoozeMinutes));
        this.snoozeMaxAttempts = Math.max(1, Math.min(5, this.snoozeMaxAttempts));
        this.snoozeUsedCount = Math.max(0, Math.min(this.snoozeMaxAttempts, this.snoozeUsedCount));
    }

    public static String builtinToneLabel(String toneId) {
        if (toneId == null) return "Morning Bell";
        switch (toneId) {
            case "gentle_wake": return "Gentle Wake";
            case "classic_alarm": return "Classic Alarm";
            case "digital_alarm": return "Digital Alarm";
            case "sunrise": return "Sunrise";
            case "strong_wake_up": return "Strong Wake Up";
            case "morning_bell":
            default:
                return "Morning Bell";
        }
    }

    public String repeatDaysJson() {
        JSONArray arr = new JSONArray();
        if (repeatDays != null) {
            for (Integer d : repeatDays) arr.put(d);
        }
        return arr.toString();
    }

    public static List<Integer> parseRepeatDaysJson(String json) {
        List<Integer> out = new ArrayList<>();
        if (json == null || json.trim().isEmpty()) return out;
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                int val = arr.optInt(i, -1);
                if (val >= 1 && val <= 7) out.add(val);
            }
        } catch (JSONException ignored) {}
        return normalizeRepeatDays(out);
    }

    public static AlarmRecord fromJSObject(JSObject obj, String fallbackId) {
        AlarmRecord r = new AlarmRecord();
        String id = obj.getString("id", fallbackId);
        r.id = id != null ? id.trim() : "";
        r.label = obj.getString("label", "");
        r.hour = obj.getInteger("hour", 7);
        r.minute = obj.getInteger("minute", 0);

        List<Integer> days = new ArrayList<>();
        JSONArray daysArr = obj.optJSONArray("repeatDays");
        if (daysArr != null) {
            for (int i = 0; i < daysArr.length(); i++) {
                int v = daysArr.optInt(i, -1);
                if (v >= 1 && v <= 7) days.add(v);
            }
        }
        r.repeatDays = normalizeRepeatDays(days);

        Boolean enabledVal = obj.getBoolean("enabled", true);
        r.enabled = enabledVal != null && enabledVal;
        r.audioSource = obj.getString("audioSource", "builtin");
        r.audioUri = obj.getString("audioUri", "morning_bell");
        r.audioLabel = obj.getString("audioLabel", "");
        r.volume = obj.getInteger("volume", 85);
        Boolean vibrateVal = obj.getBoolean("vibrate", true);
        r.vibrate = vibrateVal != null && vibrateVal;
        r.difficulty = obj.getString("difficulty", "easy");
        r.questionCount = obj.getInteger("questionCount", 3);

        JSONObject snooze = obj.optJSONObject("snooze");
        if (snooze != null) {
            r.snoozeEnabled = snooze.optBoolean("enabled", false);
            r.snoozeMinutes = snooze.optInt("minutes", 5);
            r.snoozeMaxAttempts = snooze.optInt("maxAttempts", 2);
            r.snoozeUsedCount = snooze.optInt("usedCount", 0);
        } else {
            Boolean se = obj.getBoolean("snoozeEnabled", false);
            r.snoozeEnabled = se != null && se;
            r.snoozeMinutes = obj.getInteger("snoozeMinutes", 5);
            r.snoozeMaxAttempts = obj.getInteger("snoozeMaxAttempts", 2);
            r.snoozeUsedCount = obj.getInteger("snoozeUsedCount", 0);
        }
        r.validateAndNormalize();
        return r;
    }

    public JSObject toJSObject() {
        JSObject obj = new JSObject();
        obj.put("id", id);
        obj.put("label", label != null ? label : "");
        obj.put("hour", hour);
        obj.put("minute", minute);
        JSArray days = new JSArray();
        if (repeatDays != null) {
            for (Integer d : repeatDays) days.put(d);
        }
        obj.put("repeatDays", days);
        obj.put("enabled", enabled);
        obj.put("audioSource", audioSource);
        obj.put("audioUri", audioUri);
        obj.put("audioLabel", audioLabel);
        obj.put("volume", volume);
        obj.put("vibrate", vibrate);
        obj.put("difficulty", difficulty);
        obj.put("questionCount", questionCount);

        JSObject snooze = new JSObject();
        snooze.put("enabled", snoozeEnabled);
        snooze.put("minutes", snoozeMinutes);
        snooze.put("maxAttempts", snoozeMaxAttempts);
        snooze.put("usedCount", snoozeUsedCount);
        obj.put("snooze", snooze);

        obj.put("nextTriggerAt", nextTriggerAt);
        obj.put("snoozeUntil", snoozeUntil);
        obj.put("createdAt", createdAt);
        obj.put("updatedAt", updatedAt);
        return obj;
    }
}
