package com.zaheer.dailydiary.alarm;

import java.security.SecureRandom;

public final class AlarmMathGenerator {
    private static final SecureRandom RANDOM = new SecureRandom();

    public static final class MathQuestion {
        public final String prompt;
        public final int answer;
        public final String difficulty;

        public MathQuestion(String prompt, int answer, String difficulty) {
            this.prompt = prompt;
            this.answer = answer;
            this.difficulty = difficulty;
        }
    }

    private AlarmMathGenerator() {}

    private static int randInt(int min, int max) {
        return min + RANDOM.nextInt(Math.max(1, max - min + 1));
    }

    public static MathQuestion generate(String difficulty) {
        String diff = difficulty == null ? "easy" : difficulty.trim().toLowerCase();
        switch (diff) {
            case "medium":
                return generateMedium();
            case "hard":
                return generateHard();
            case "expert":
                return generateExpert();
            case "easy":
            default:
                return generateEasy();
        }
    }

    private static MathQuestion generateEasy() {
        if (RANDOM.nextBoolean()) {
            int a = randInt(8, 49);
            int b = randInt(6, 39);
            return new MathQuestion(a + " + " + b + " = ?", a + b, "easy");
        }
        int a = randInt(25, 89);
        int b = randInt(5, a - 4);
        return new MathQuestion(a + " - " + b + " = ?", a - b, "easy");
    }

    private static MathQuestion generateMedium() {
        if (RANDOM.nextBoolean()) {
            int a = randInt(4, 15);
            int b = randInt(3, 12);
            return new MathQuestion(a + " × " + b + " = ?", a * b, "medium");
        }
        int divisor = randInt(2, 12);
        int quotient = randInt(3, 15);
        int dividend = divisor * quotient;
        return new MathQuestion(dividend + " ÷ " + divisor + " = ?", quotient, "medium");
    }

    private static MathQuestion generateHard() {
        int kind = randInt(0, 2);
        if (kind == 0) {
            int a = randInt(4, 12);
            int b = randInt(3, 11);
            int c = randInt(7, 35);
            return new MathQuestion("(" + a + " × " + b + ") + " + c + " = ?", (a * b) + c, "hard");
        }
        if (kind == 1) {
            int d = randInt(2, 9);
            int q = randInt(4, 14);
            int dividend = d * q;
            int a = randInt(5, 16);
            int b = randInt(2, 8);
            int total = a * b + q;
            return new MathQuestion(a + " × " + b + " + " + dividend + " ÷ " + d + " = ?", total, "hard");
        }
        int a = randInt(6, 15);
        int b = randInt(4, 12);
        int sub = randInt(5, a * b - 5);
        return new MathQuestion("(" + a + " × " + b + ") - " + sub + " = ?", (a * b) - sub, "hard");
    }

    private static MathQuestion generateExpert() {
        int kind = randInt(0, 2);
        if (kind == 0) {
            int base = randInt(4, 13);
            int a = randInt(3, 9);
            int b = randInt(2, 11);
            int c = randInt(5, 25);
            int ans = (base * base) + (a * b) - c;
            return new MathQuestion(base + "² + (" + a + " × " + b + ") - " + c + " = ?", ans, "expert");
        }
        if (kind == 1) {
            int d = randInt(3, 9);
            int q = randInt(4, 15);
            int dividend = d * q;
            int m1 = randInt(6, 14);
            int m2 = randInt(4, 12);
            int add = randInt(10, 40);
            int ans = (m1 * m2) - q + add;
            return new MathQuestion("(" + m1 + " × " + m2 + ") - (" + dividend + " ÷ " + d + ") + " + add + " = ?", ans, "expert");
        }
        int x = randInt(3, 11);
        int y = randInt(4, 9);
        int z = randInt(2, 7);
        int w = randInt(8, 24);
        int ans = ((x + y) * z) + w;
        return new MathQuestion("(" + x + " + " + y + ") × " + z + " + " + w + " = ?", ans, "expert");
    }

    public static boolean isCorrect(MathQuestion question, String userInput) {
        if (question == null || userInput == null) return false;
        String cleaned = userInput.trim();
        if (!cleaned.matches("^-?\\d+$")) return false;
        try {
            return Integer.parseInt(cleaned) == question.answer;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }
}
