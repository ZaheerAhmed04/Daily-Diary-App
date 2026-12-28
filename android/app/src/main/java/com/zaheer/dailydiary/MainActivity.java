package com.zaheer.dailydiary;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.zaheer.dailydiary.alarm.MathAlarmPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MathAlarmPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
