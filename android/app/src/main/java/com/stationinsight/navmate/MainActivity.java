package com.stationinsight.navmate;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Before super: the bridge is built there, with the plugins known by then.
        registerPlugin(SaveFilePlugin.class);
        registerPlugin(NoticesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
