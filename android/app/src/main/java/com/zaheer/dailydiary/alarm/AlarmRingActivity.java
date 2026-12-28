package com.zaheer.dailydiary.alarm;

import android.app.KeyguardManager;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Full-screen native Math Alarm ringing & challenge screen.
 * Keeps the device awake, displays over lock screen where permitted, blocks accidental
 * Back dismissal, and stops audio/vibration only when all required math questions
 * are answered correctly (or when a limited Snooze is used).
 */
public class AlarmRingActivity extends AppCompatActivity {
    private AlarmRecord alarm;
    private AlarmMathGenerator.MathQuestion currentQuestion;
    private int totalQuestions = 3;
    private int solvedCount = 0;
    private final StringBuilder inputBuffer = new StringBuilder();
    private boolean challengeCompleted = false;

    private TextView clockView;
    private TextView progressView;
    private TextView questionView;
    private TextView answerView;
    private TextView feedbackView;
    private Button snoozeBtn;

    private final Handler clockHandler = new Handler(Looper.getMainLooper());
    private final Runnable clockTick = new Runnable() {
        @Override
        public void run() {
            updateClock();
            clockHandler.postDelayed(this, 1000L);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureLockScreenWindow();

        String alarmId = getIntent() != null ? getIntent().getStringExtra(AlarmScheduler.EXTRA_ALARM_ID) : null;
        if (!AlarmRecord.isValidAlarmId(alarmId)) {
            alarmId = AlarmForegroundService.getActiveAlarmId();
        }
        if (AlarmRecord.isValidAlarmId(alarmId)) {
            alarm = AlarmDatabase.getInstance(this).getAlarmById(alarmId);
        }

        if (alarm == null) {
            AlarmForegroundService.stopServiceNow(this);
            finish();
            return;
        }

        totalQuestions = Math.max(1, alarm.questionCount);
        solvedCount = 0;

        setContentView(buildUi());
        loadNextQuestion();
        updateClock();

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (challengeCompleted) {
                    finish();
                } else {
                    showFeedback("Solve all math questions to stop this alarm.", true);
                }
            }
        });
    }

    private void configureLockScreenWindow() {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) {
                km.requestDismissKeyguard(this, null);
            }
        } else {
            getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                    WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD
            );
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
        ));
    }

    private GradientDrawable roundedBox(int bgColor, int strokeColor, int strokeDp, int radiusDp) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(bgColor);
        d.setCornerRadius(dp(radiusDp));
        if (strokeDp > 0) {
            d.setStroke(dp(strokeDp), strokeColor);
        }
        return d;
    }

    private View buildUi() {
        int bg = Color.parseColor("#202124");
        int surface = Color.parseColor("#303134");
        int surfaceAlt = Color.parseColor("#292A2D");
        int border = Color.parseColor("#55565A");
        int textPrimary = Color.parseColor("#FFFFFF");
        int textMuted = Color.parseColor("#D1D5DB");
        int accentBg = Color.parseColor("#FFFFFF");
        int accentText = Color.parseColor("#202124");

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(bg);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(20), dp(28), dp(20), dp(24));
        scroll.addView(root, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView badge = new TextView(this);
        badge.setText("MATH ALARM");
        badge.setTextColor(textMuted);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setLetterSpacing(0.14f);
        badge.setPadding(dp(14), dp(6), dp(14), dp(6));
        badge.setBackground(roundedBox(surfaceAlt, border, 1, 999));
        root.addView(badge);

        clockView = new TextView(this);
        clockView.setTextColor(textPrimary);
        clockView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 48);
        clockView.setTypeface(Typeface.DEFAULT_BOLD);
        clockView.setPadding(0, dp(14), 0, dp(4));
        root.addView(clockView);

        TextView labelView = new TextView(this);
        String labelText = alarm.label != null && !alarm.label.isEmpty() ? alarm.label : "Time to wake up";
        labelView.setText(labelText);
        labelView.setTextColor(textMuted);
        labelView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        labelView.setPadding(0, 0, 0, dp(10));
        root.addView(labelView);

        if (AlarmForegroundService.wasAudioFallbackUsed()) {
            TextView fallbackNote = new TextView(this);
            fallbackNote.setText("Selected audio unavailable — playing Morning Bell fallback.");
            fallbackNote.setTextColor(textMuted);
            fallbackNote.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            fallbackNote.setGravity(Gravity.CENTER);
            fallbackNote.setPadding(0, 0, 0, dp(10));
            root.addView(fallbackNote);
        }

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setPadding(dp(18), dp(20), dp(18), dp(18));
        card.setBackground(roundedBox(surface, border, 1, 18));
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        cardLp.setMargins(0, dp(6), 0, dp(16));
        root.addView(card, cardLp);

        progressView = new TextView(this);
        progressView.setTextColor(textMuted);
        progressView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        progressView.setTypeface(Typeface.DEFAULT_BOLD);
        card.addView(progressView);

        questionView = new TextView(this);
        questionView.setTextColor(textPrimary);
        questionView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        questionView.setTypeface(Typeface.DEFAULT_BOLD);
        questionView.setGravity(Gravity.CENTER);
        questionView.setPadding(0, dp(16), 0, dp(14));
        card.addView(questionView);

        answerView = new TextView(this);
        answerView.setTextColor(textPrimary);
        answerView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        answerView.setTypeface(Typeface.DEFAULT_BOLD);
        answerView.setGravity(Gravity.CENTER);
        answerView.setMinHeight(dp(56));
        answerView.setHint("Type answer");
        answerView.setHintTextColor(border);
        answerView.setBackground(roundedBox(bg, border, 1, 12));
        answerView.setPadding(dp(16), dp(10), dp(16), dp(10));
        LinearLayout.LayoutParams ansLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        card.addView(answerView, ansLp);

        feedbackView = new TextView(this);
        feedbackView.setTextColor(textMuted);
        feedbackView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        feedbackView.setGravity(Gravity.CENTER);
        feedbackView.setMinHeight(dp(24));
        feedbackView.setPadding(0, dp(10), 0, 0);
        card.addView(feedbackView);

        GridLayout pad = new GridLayout(this);
        pad.setColumnCount(3);
        pad.setRowCount(4);
        pad.setAlignmentMode(GridLayout.ALIGN_BOUNDS);
        LinearLayout.LayoutParams padLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        root.addView(pad, padLp);

        String[] keys = {"1", "2", "3", "4", "5", "6", "7", "8", "9", "−", "0", "⌫"};
        for (String key : keys) {
            Button btn = new Button(this);
            btn.setText(key);
            btn.setAllCaps(false);
            btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
            btn.setTypeface(Typeface.DEFAULT_BOLD);
            btn.setTextColor(textPrimary);
            btn.setBackground(roundedBox(surface, border, 1, 14));
            btn.setOnClickListener(v -> onKeypadPress(key));
            GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
            glp.width = 0;
            glp.height = dp(58);
            glp.columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f);
            glp.setMargins(dp(5), dp(5), dp(5), dp(5));
            pad.addView(btn, glp);
        }

        Button submitBtn = new Button(this);
        submitBtn.setText("Submit Answer");
        submitBtn.setAllCaps(false);
        submitBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        submitBtn.setTypeface(Typeface.DEFAULT_BOLD);
        submitBtn.setTextColor(accentText);
        submitBtn.setBackground(roundedBox(accentBg, accentBg, 0, 14));
        submitBtn.setOnClickListener(v -> onSubmitAnswer());
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(54)
        );
        subLp.setMargins(dp(5), dp(14), dp(5), dp(8));
        root.addView(submitBtn, subLp);

        int remainingSnooze = alarm.snoozeEnabled
                ? Math.max(0, alarm.snoozeMaxAttempts - alarm.snoozeUsedCount)
                : 0;
        if (remainingSnooze > 0) {
            snoozeBtn = new Button(this);
            snoozeBtn.setText("Snooze " + alarm.snoozeMinutes + " min (" + remainingSnooze + " left)");
            snoozeBtn.setAllCaps(false);
            snoozeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            snoozeBtn.setTypeface(Typeface.DEFAULT_BOLD);
            snoozeBtn.setTextColor(textMuted);
            snoozeBtn.setBackground(roundedBox(surfaceAlt, border, 1, 12));
            snoozeBtn.setOnClickListener(v -> onSnooze());
            LinearLayout.LayoutParams snzLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(48)
            );
            snzLp.setMargins(dp(5), dp(4), dp(5), 0);
            root.addView(snoozeBtn, snzLp);
        }

        return scroll;
    }

    private void onKeypadPress(String key) {
        if ("⌫".equals(key)) {
            if (inputBuffer.length() > 0) {
                inputBuffer.deleteCharAt(inputBuffer.length() - 1);
            }
        } else if ("−".equals(key)) {
            if (inputBuffer.length() == 0) {
                inputBuffer.append('-');
            } else if (inputBuffer.charAt(0) == '-') {
                inputBuffer.deleteCharAt(0);
            } else {
                inputBuffer.insert(0, '-');
            }
        } else if (inputBuffer.length() < 8) {
            inputBuffer.append(key);
        }
        answerView.setText(inputBuffer.toString());
    }

    private void loadNextQuestion() {
        currentQuestion = AlarmMathGenerator.generate(alarm.difficulty);
        inputBuffer.setLength(0);
        answerView.setText("");
        String diffLabel = alarm.difficulty.substring(0, 1).toUpperCase(Locale.ROOT)
                + alarm.difficulty.substring(1);
        progressView.setText("Question " + (solvedCount + 1) + " of " + totalQuestions + "  •  " + diffLabel);
        questionView.setText(currentQuestion.prompt);
        showFeedback("", false);
    }

    private void onSubmitAnswer() {
        String raw = inputBuffer.toString().trim();
        if (raw.isEmpty() || "-".equals(raw)) {
            showFeedback("Enter your answer first.", true);
            return;
        }
        if (AlarmMathGenerator.isCorrect(currentQuestion, raw)) {
            solvedCount++;
            if (solvedCount >= totalQuestions) {
                challengeCompleted = true;
                AlarmForegroundService.dismissCurrentAlarm(this);
                MathAlarmPlugin.notifyAlarmDismissed(alarm.id);
                finish();
                return;
            }
            loadNextQuestion();
            showFeedback("Correct! Keep going.", false);
        } else {
            inputBuffer.setLength(0);
            answerView.setText("");
            showFeedback("Incorrect answer — alarm will keep ringing.", true);
        }
    }

    private void onSnooze() {
        if (!alarm.snoozeEnabled || alarm.snoozeUsedCount >= alarm.snoozeMaxAttempts) {
            showFeedback("No snooze attempts remaining.", true);
            if (snoozeBtn != null) snoozeBtn.setVisibility(View.GONE);
            return;
        }
        challengeCompleted = true;
        AlarmForegroundService.stopServiceNow(this);
        AlarmScheduler.scheduleSnooze(this, alarm, alarm.snoozeMinutes);
        MathAlarmPlugin.notifyAlarmSnoozed(alarm.id, alarm.snoozeUntil);
        finish();
    }

    private void showFeedback(String message, boolean isError) {
        feedbackView.setText(message);
        feedbackView.setTextColor(Color.parseColor(isError ? "#FCA5A5" : "#D1D5DB"));
    }

    private void updateClock() {
        boolean is24 = android.text.format.DateFormat.is24HourFormat(this);
        SimpleDateFormat fmt = new SimpleDateFormat(is24 ? "HH:mm" : "h:mm a", Locale.getDefault());
        clockView.setText(fmt.format(new Date()));
    }

    @Override
    protected void onResume() {
        super.onResume();
        clockHandler.post(clockTick);
    }

    @Override
    protected void onPause() {
        clockHandler.removeCallbacks(clockTick);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        clockHandler.removeCallbacks(clockTick);
        super.onDestroy();
    }
}
