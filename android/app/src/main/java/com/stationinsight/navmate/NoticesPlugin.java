package com.stationinsight.navmate;

import android.Manifest;
import android.app.NotificationManager;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Asks whether NavMate may show notifications. From Android 13 on, the notice
 * that tracking is running stays hidden until the crew has said yes. The
 * permission itself comes with the background location plugin. Used by
 * src/lib/native.ts.
 */
@CapacitorPlugin(
    name = "Notices",
    permissions = @Permission(alias = "notices", strings = { Manifest.permission.POST_NOTIFICATIONS })
)
public class NoticesPlugin extends Plugin {

    /** Answers `shown`: whether the phone shows NavMate's notifications now. It asks at most twice, ever. */
    @PluginMethod
    public void ask(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notices") == PermissionState.GRANTED) {
            answer(call);
        } else {
            requestPermissionForAlias("notices", call, "onAnswer");
        }
    }

    @PermissionCallback
    private void onAnswer(PluginCall call) {
        answer(call);
    }

    private void answer(PluginCall call) {
        boolean shown = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            shown = manager != null && manager.areNotificationsEnabled();
        }
        JSObject result = new JSObject();
        result.put("shown", shown);
        call.resolve(result);
    }
}
